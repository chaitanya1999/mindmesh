import type { Express, Request, Response } from "express";
import { buildTriplets } from "../../core/proposals/proposalPreview.ts";
import { asyncRoute, parseDepth, parseLimit, parseSearchLimit } from "./routeSupport.ts";
import type { Body, GraphResponses, RouteServices } from "./routeSupport.ts";

// /api/hitl/*: the review page. Proposals (list, detail, reviewer notes, regenerate, preview, approve, reject) and
// direct reviewer edits. HitlService decides what may be written; these routes only shape the responses.

// HitlService validates the reviewer name; responses echo it trimmed.
function reviewerName(body: Body): string {
	return String(body?.reviewedBy ?? "").trim();
}

export function registerHitlRoutes(app: Express, { hitlService }: RouteServices, { withGraphSchema, withApprovedGraph, hitlGraph }: GraphResponses): void {
	app.get("/api/hitl/notes", asyncRoute(async (req, res) => {
		const limit = parseSearchLimit(req.query.limit || 100);
		const { notes, total } = await hitlService.listProposals({ limit });

		res.json({ notes, total, limit });
	}));

	app.get("/api/hitl/notes/:id", asyncRoute(async (req, res) => {
		const note = await hitlService.getProposal(String(req.params.id));

		res.json({ note: hitlService.noteDetail(note) });
	}));

	app.put("/api/hitl/notes/:id/reviewer-notes", asyncRoute(async (req, res) => {
		const note = await hitlService.saveReviewerNotes({ noteId: String(req.params.id), reviewerNotes: req.body?.reviewerNotes });

		res.json({ note: hitlService.noteDetail(note) });
	}));

	// Overwrites the proposal with a fresh extraction guided by the reviewer notes; the note is untouched if it fails.
	app.post("/api/hitl/notes/:id/regenerate", asyncRoute(async (req, res) => {
		const result = await hitlService.regenerate({
			noteId: String(req.params.id),
			reviewerNotes: req.body?.reviewerNotes,
			previousProposal: req.body?.llmResponse,
			regeneratedBy: req.body?.reviewedBy,
		});

		res.json({ note: hitlService.noteDetail(result.note) });
	}));

	// HITL previews carry the scope switches too: on /hitl they are the only graph responses the UI loads.
	app.get("/api/hitl/notes/:id/graph", asyncRoute(async (req, res) => {
		res.json(withGraphSchema(await hitlService.previewProposal({ noteId: String(req.params.id), depth: parseDepth(req.query.depth ?? 2) })));
	}));

	app.post("/api/hitl/notes/:id/graph", asyncRoute(async (req, res) => {
		res.json(withGraphSchema(await hitlService.previewProposal({
			noteId: String(req.params.id),
			depth: parseDepth(req.body?.depth ?? 2),
			llmResponse: req.body?.llmResponse,
		})));
	}));

	app.get("/api/hitl/graph", asyncRoute(async (req, res) => {
		res.json(withGraphSchema(await hitlService.previewAll(parseLimit(req.query.limit))));
	}));

	app.post("/api/hitl/notes/:id/approve", asyncRoute(async (req, res) => {
		const { storedGraph, graphPayload } = await hitlService.approve({
			noteId: String(req.params.id),
			reviewedBy: req.body?.reviewedBy,
			llmResponse: req.body?.llmResponse ?? req.body?.editedResponse,
		});

		res.json({
			status: "approved",
			applied: true,
			reviewedBy: reviewerName(req.body),
			nodes: storedGraph.nodes,
			relations: storedGraph.relations,
			nodeDeletes: storedGraph.nodeDeletes,
			relationDeletes: storedGraph.relationDeletes,
			deletedNodeIds: storedGraph.deletedNodeIds,
			deletedRelationIds: storedGraph.deletedRelationIds,
			triplets: buildTriplets(storedGraph),
			schemaSuggestions: graphPayload.schemaSuggestions,
			schemaViolations: graphPayload.schemaViolations ?? [],
			schemaWarnings: graphPayload.schemaWarnings,
			graph: await hitlGraph(),
		});
	}));

	app.delete("/api/hitl/notes/:id", asyncRoute(async (req, res) => {
		const note = await hitlService.reject({ noteId: String(req.params.id) });

		res.json({
			status: "rejected",
			deleted: true,
			id: note.id,
		});
	}));

	// Direct reviewer edits: applied at once when schema-valid, otherwise stored as a proposal (202).

	async function sendReviewerEdit(req: Request, res: Response, result: { pending?: object } & Record<string, unknown>, field: "node" | "relation"): Promise<void> {
		if (result.pending) {
			res.status(202).json(await withApprovedGraph(result.pending));
			return;
		}

		res.json({
			status: "applied",
			applied: true,
			reviewedBy: reviewerName(req.body),
			[field]: result[field],
			graph: await hitlGraph(),
		});
	}

	app.post("/api/hitl/nodes", asyncRoute(async (req, res) => {
		const result = await hitlService.editNode({ body: req.body, reviewedBy: req.body?.reviewedBy });
		await sendReviewerEdit(req, res, result, "node");
	}));

	app.put("/api/hitl/nodes/:id", asyncRoute(async (req, res) => {
		const result = await hitlService.editNode({ body: req.body, nodeId: String(req.params.id), reviewedBy: req.body?.reviewedBy });
		await sendReviewerEdit(req, res, result, "node");
	}));

	app.delete("/api/hitl/nodes/:id", asyncRoute(async (req, res) => {
		const result = await hitlService.deleteNode({ nodeId: String(req.params.id), reviewedBy: req.body?.reviewedBy });

		res.json({
			status: "applied",
			applied: true,
			reviewedBy: reviewerName(req.body),
			deletedNodeId: result.nodeId,
			deletedRelationIds: result.relationIds ?? [],
			graph: await hitlGraph(),
		});
	}));

	app.post("/api/hitl/relations", asyncRoute(async (req, res) => {
		const result = await hitlService.editRelation({ body: req.body, reviewedBy: req.body?.reviewedBy });
		await sendReviewerEdit(req, res, result, "relation");
	}));

	app.put("/api/hitl/relations/:id", asyncRoute(async (req, res) => {
		const result = await hitlService.editRelation({ body: req.body, relationId: String(req.params.id), reviewedBy: req.body?.reviewedBy });
		await sendReviewerEdit(req, res, result, "relation");
	}));

	app.delete("/api/hitl/relations/:id", asyncRoute(async (req, res) => {
		const result = await hitlService.deleteRelation({ relationId: String(req.params.id), reviewedBy: req.body?.reviewedBy });

		res.json({
			status: "applied",
			applied: true,
			reviewedBy: reviewerName(req.body),
			deletedRelationId: result.relationId,
			graph: await hitlGraph(),
		});
	}));
}

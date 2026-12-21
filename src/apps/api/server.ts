import express from "express";
import type { NextFunction, Request, Response } from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import multer from "multer";
import { getConfig, describeRuntime } from "../../core/config.ts";
import { buildTriplets } from "../../core/proposals/hitlService.ts";
import { createMindMesh } from "../../bootstrap/createMindMesh.ts";
import type { MindMesh } from "../../bootstrap/createMindMesh.ts";
import type { AdminSessions } from "../../core/admin/adminAuth.ts";
import type { AdminAuditLog } from "../../core/admin/auditLog.ts";
import { isMainModule } from "../../shared/process.ts";
import { registerAdminRoutes } from "./adminRoutes.ts";
import type { AsyncRoute } from "./adminRoutes.ts";
import { readEditableGraphSchema, saveEditableGraphSchema } from "../../core/schema/graphSchema.ts";
import { getScopeSettings } from "../../core/contracts/scope.ts";

// HTTP layer only: request parsing, file uploads, and response shapes. HITL decisions live in HitlService,
// graph writes in GraphWriteService.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// The browser app (src/apps/web), served as static files.
const publicDir = path.join(__dirname, "..", "web");
const DEFAULT_GRAPH_LIMIT = 150;
const DEFAULT_SEARCH_LIMIT = 20;
const DEFAULT_NEIGHBORHOOD_DEPTH = 1;
const DEFAULT_JOB_DEPTH = 2;
const MAX_INGEST_FILES = 10;
const MAX_INGEST_FILE_SIZE_BYTES = 25 * 1024 * 1024;
const SUPPORTED_INGEST_FILE_EXTENSIONS = new Set(["pdf", "docx", "doc"]);
const port = Number(process.env.KG_WEB_PORT || process.env.PORT || 3000);

type UploadedFile = Express.Multer.File;
// Errors may carry an HTTP status and `expose` (show the message even for a 5xx).
type HttpError = Error & { status?: number; expose?: boolean };

function httpError(message: string, status: number): HttpError {
	return Object.assign(new Error(message), { status });
}

// What createApp() needs: the MindMesh services, plus admin route options in tests (sessions, audit log).
export type AppServices = MindMesh & { adminRouteOptions?: { sessions?: AdminSessions; auditLog?: AdminAuditLog } };


const upload = multer({
	storage: multer.memoryStorage(),
	limits: {
		fileSize: MAX_INGEST_FILE_SIZE_BYTES,
		files: MAX_INGEST_FILES,
	},
	fileFilter(_req, file, callback) {
		if (SUPPORTED_INGEST_FILE_EXTENSIONS.has(fileExtension(file))) {
			callback(null, true);
			return;
		}

		callback(httpError("Only PDF, DOCX, or DOC files can be uploaded.", 400));
	},
});

function parseLimit(value: unknown): number {
	return Math.max(1, Math.min(Number(value) || DEFAULT_GRAPH_LIMIT, 500));
}

function parseSearchLimit(value: unknown): number {
	return Math.max(1, Math.min(Number(value) || DEFAULT_SEARCH_LIMIT, 100));
}

function parseDepth(value: unknown): number {
	return Math.max(0, Math.min(Number(value) || DEFAULT_NEIGHBORHOOD_DEPTH, 4));
}

function parseJobDepth(value: unknown): number {
	return Math.max(0, Math.min(Number(value) || DEFAULT_JOB_DEPTH, 4));
}

// Request bodies are parsed JSON or form fields.
type Body = Record<string, unknown> | undefined;

function requireText(body: Body): string {
	const text = String(body?.text ?? "").trim();
	if (!text) {
		throw httpError("Text is required.", 400);
	}

	return text;
}

function optionalSessionId(body: Body): string | undefined {
	const text = String(body?.sessionId ?? "").trim();
	return text || undefined;
}

function optionalMemoryMessages(body: Body): unknown[] {
	return Array.isArray(body?.memoryMessages) ? body.memoryMessages : [];
}

function fileExtension(file: UploadedFile): string {
	return String(file?.originalname ?? "")
		.split(".")
		.pop()
		?.toLowerCase() ?? "";
}

function uploadedFiles(req: Request): UploadedFile[] {
	if (Array.isArray(req.files)) {
		return req.files;
	}

	if (req.files && typeof req.files === "object") {
		return Object.values(req.files).flat();
	}

	return [];
}

// The document readers load on the first upload of their kind, so the server starts even when one of them
// cannot load (pdf-parse needs a native canvas build, an optional npm package).
async function extractPdfText(file: UploadedFile): Promise<string> {
	const { PDFParse } = await import("pdf-parse");
	const parser = new PDFParse({ data: file.buffer });
	try {
		const result = await parser.getText();
		return result.text;
	} finally {
		await parser.destroy().catch(() => {});
	}
}

async function extractWordText(file: UploadedFile): Promise<string> {
	const extension = fileExtension(file);

	if (extension === "docx") {
		const { default: mammoth } = await import("mammoth");
		const result = await mammoth.extractRawText({ buffer: file.buffer });
		return result.value;
	}

	const { default: WordExtractor } = await import("word-extractor");
	const document = await new WordExtractor().extract(file.buffer);
	return document.getBody();
}

async function extractUploadedText(file: UploadedFile): Promise<string> {
	const extension = fileExtension(file);

	if (extension === "pdf") {
		return extractPdfText(file);
	}

	if (extension === "doc" || extension === "docx") {
		return extractWordText(file);
	}

	throw httpError("Only PDF, DOCX, or DOC files can be uploaded.", 400);
}

async function buildIngestText(req: Request): Promise<string> {
	const text = String(req.body?.text ?? "").trim();
	const files = uploadedFiles(req);

	if (files.length === 0) {
		return requireText(req.body);
	}

	const extractedTexts = await Promise.all(files.map(async (file) => (
		String(await extractUploadedText(file) ?? "").trim()
	)));
	const combinedText = [text, ...extractedTexts]
		.filter(Boolean)
		.join("\n\n");

	if (!combinedText) {
		throw httpError("Uploaded files did not contain readable text.", 400);
	}

	return combinedText;
}

function requireIngestUserName(req: Request): string {
	const userName = String(req.body?.userName ?? "").trim();
	if (!userName) {
		throw httpError("User name is required for ingestion.", 400);
	}

	return userName;
}

// HitlService validates the reviewer name; responses echo it trimmed.
function reviewerName(body: Body): string {
	return String(body?.reviewedBy ?? "").trim();
}

const asyncRoute: AsyncRoute = (handler) => {
	return async (req, res, next) => {
		try {
			await handler(req, res);
		} catch (error) {
			next(error);
		}
	};
};

// Builds the Express app without listening, so tests can start it with in-memory stores.
export function createApp(services: AppServices): express.Express {
	const { config, graphStore, hitlService, ragService, jobsService, adminService } = services;
	const app = express();

	// The UI reads type lists and scope values from `schema`, and which scope fields to show from `scopeSettings`.
	function withGraphSchema<Graph extends object>(graph: Graph) {
		return {
			...graph,
			schema: hitlService.currentSchema(),
			scopeSettings: getScopeSettings(),
		};
	}

	// A proposal response also carries the refreshed approved graph for the UI.
	async function withApprovedGraph<Proposal extends object>(proposal: Proposal) {
		return {
			...proposal,
			graph: withGraphSchema(await graphStore.getGraphPreview(DEFAULT_GRAPH_LIMIT)),
		};
	}

	async function hitlGraph() {
		return withGraphSchema(await hitlService.previewAll(DEFAULT_GRAPH_LIMIT));
	}

	app.use(express.json({ limit: "25mb" }));
	app.use(express.static(publicDir));

	app.get("/api/graph", asyncRoute(async (req, res) => {
		const limit = parseLimit(req.query.limit);
		const graph = await graphStore.getGraphPreview(limit);

		res.json({
			...withGraphSchema(graph),
			limit,
		});
	}));

	app.get("/api/nodes/search", asyncRoute(async (req, res) => {
		const query = String(req.query.q ?? "").trim();
		const limit = parseSearchLimit(req.query.limit);
		const nodes = await graphStore.searchNodes(query, limit);

		res.json({ nodes, query, limit });
	}));

	app.get("/api/nodes/:id/neighborhood", asyncRoute(async (req, res) => {
		const depth = parseDepth(req.query.depth);
		const graph = await graphStore.getNodeNeighborhood(String(req.params.id), depth);

		res.json({ ...withGraphSchema(graph), depth });
	}));

	app.get("/api/nodes/:id/relations", asyncRoute(async (req, res) => {
		const relations = await graphStore.getRelationsForNode(String(req.params.id));

		res.json({ relations });
	}));

	// Main-page edits are always proposals.

	app.post("/api/nodes", asyncRoute(async (req, res) => {
		const proposal = await hitlService.proposeNode({ body: req.body, userName: req.body?.userName });
		res.status(202).json(await withApprovedGraph(proposal));
	}));

	app.put("/api/nodes/:id", asyncRoute(async (req, res) => {
		const proposal = await hitlService.proposeNode({ body: req.body, nodeId: String(req.params.id), userName: req.body?.userName });
		res.status(202).json(await withApprovedGraph(proposal));
	}));

	app.delete("/api/nodes/:id", asyncRoute(async (req, res) => {
		const proposal = await hitlService.proposeNodeDelete({ nodeId: String(req.params.id), userName: req.body?.userName });
		res.status(202).json(await withApprovedGraph(proposal));
	}));

	app.post("/api/relations", asyncRoute(async (req, res) => {
		const proposal = await hitlService.proposeRelation({ body: req.body, userName: req.body?.userName });
		res.status(202).json(await withApprovedGraph(proposal));
	}));

	app.put("/api/relations/:id", asyncRoute(async (req, res) => {
		const proposal = await hitlService.proposeRelation({ body: req.body, relationId: String(req.params.id), userName: req.body?.userName });
		res.status(202).json(await withApprovedGraph(proposal));
	}));

	app.delete("/api/relations/:id", asyncRoute(async (req, res) => {
		const proposal = await hitlService.proposeRelationDelete({ relationId: String(req.params.id), userName: req.body?.userName });
		res.status(202).json(await withApprovedGraph(proposal));
	}));

	app.post("/api/ask", asyncRoute(async (req, res) => {
		const text = requireText(req.body);
		const result = await ragService.answer({
			query: text,
			source: "web",
			sessionId: optionalSessionId(req.body),
			memoryMessages: optionalMemoryMessages(req.body),
			includeUnverifiedKnowledge: Boolean(req.body?.includeUnverifiedKnowledge),
			scope: req.body?.scope ?? "",
		});

		res.json({
			answer: result.answer,
			entryNodes: result.entryNodes,
			graph: result.graph,
			depth: result.depth,
			scope: result.scope,
			sessionId: result.sessionId,
		});
	}));

	app.post("/api/jobs/scanner", asyncRoute(async (req, res) => {
		const result = await jobsService.runJob({
			jobType: "scanner",
			depth: parseJobDepth(req.body?.depth),
			nodeId: req.body?.nodeId,
		});

		res.json(result);
	}));

	app.post("/api/jobs/nugget", asyncRoute(async (req, res) => {
		const result = await jobsService.runJob({
			jobType: "nugget",
			depth: parseJobDepth(req.body?.depth),
			nodeId: req.body?.nodeId,
		});

		res.json(result);
	}));

	app.get("/api/schema", asyncRoute(async (_req, res) => {
		res.json(readEditableGraphSchema(config));
	}));

	// The editor must say which version of the file it edited (`expectedHash`, the contentHash it loaded), so a save can
	// never skip the stale check. Admin restore writes through saveEditableGraphSchema() directly and overwrites.
	app.put("/api/schema", asyncRoute(async (req, res) => {
		if (!req.body?.expectedHash) {
			throw httpError("Saving the schema needs the version it was loaded from (expectedHash). Reload the page; if this repeats, restart the server so the editor and the server match.", 428);
		}
		try {
			const result = saveEditableGraphSchema(config, {
				rawJson: req.body?.rawJson,
				schema: req.body?.schema,
				expectedHash: req.body?.expectedHash,
			});

			res.json({
				...result,
				status: "saved",
			});
		} catch (error) {
			// 409 when the file changed since the editor loaded it; anything else is a bad schema.
			const failure = (error instanceof Error ? error : new Error(String(error))) as HttpError;
			failure.status = failure.status ?? 400;
			throw failure;
		}
	}));

	// HITL proposals.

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

	app.post("/api/ingest", upload.fields([
		{ name: "files", maxCount: MAX_INGEST_FILES },
		{ name: "file", maxCount: MAX_INGEST_FILES },
	]), asyncRoute(async (req, res) => {
		const text = await buildIngestText(req);
		const storedGraph = await hitlService.ingestText({
			text,
			source: "web",
			userName: requireIngestUserName(req),
			scope: req.body?.scope ?? "",
		});
		// A proposal stored for review, or null when the records were applied.
		const pending = "hitlNote" in storedGraph ? storedGraph : null;
		const graph = await graphStore.getGraphPreview(DEFAULT_GRAPH_LIMIT);

		res.json({
			status: pending?.status ?? "applied",
			applied: !pending,
			hitlNote: pending?.hitlNote,
			nodes: storedGraph.nodes,
			relations: storedGraph.relations,
			nodeDeletes: storedGraph.nodeDeletes,
			relationDeletes: storedGraph.relationDeletes,
			deletedNodeIds: storedGraph.deletedNodeIds,
			deletedRelationIds: storedGraph.deletedRelationIds,
			triplets: buildTriplets(storedGraph),
			schemaSuggestions: pending?.schemaSuggestions,
			schemaViolations: pending?.schemaViolations ?? [],
			schemaWarnings: pending?.schemaWarnings,
			reviewReasons: pending?.reviewReasons ?? [],
			graph: withGraphSchema(graph),
		});
	}));

	// Admin panel API (session, password re-entry, audit log): src/apps/api/adminRoutes.ts. Tests pass
	// `adminRouteOptions` (sessions, audit log) through the services.
	registerAdminRoutes(app, { config, adminService, asyncRoute, ...services.adminRouteOptions });

	app.get(/^\/admin\/?$/, (_req, res) => {
		res.sendFile(path.join(publicDir, "index.html"));
	});

	app.get(/^\/hitl\/?$/, (_req, res) => {
		res.sendFile(path.join(publicDir, "index.html"));
	});

	app.get(/^\/jobs\/?$/, (_req, res) => {
		res.sendFile(path.join(publicDir, "index.html"));
	});

	app.get(/^\/schema\/?$/, (_req, res) => {
		res.sendFile(path.join(publicDir, "index.html"));
	});

	app.use((_req: Request, res: Response) => {
		res.status(404).json({ error: "Not found." });
	});

	app.use((error: HttpError, _req: Request, res: Response, _next: NextFunction) => {
		const status = Number(error.status) || (error.name === "MulterError" ? 400 : 500);
		// 501: a feature the configured stores or providers do not offer; an expected answer, not a server fault.
		// Its message says what is missing and is not logged, so it is always shown. Other 5xx details stay in the
		// terminal unless the error is marked `expose` (for example a vector sync failure, where the user must know
		// the graph was saved).
		const notOffered = status === 501;
		const message = status >= 500 && !notOffered && !error.expose ? "Server error. Check the terminal for details." : error.message;

		if (status >= 500 && !notOffered) {
			console.error(error);
		}

		res.status(status).json({ error: message });
	});

	return app;
}

async function main() {
	const services = await createMindMesh(getConfig());
	const app = createApp(services);
	const server = app.listen(port, () => {
		console.log("MindMesh web server started.");
		console.log(JSON.stringify({
			...describeRuntime(services.config),
			port,
			url: `http://localhost:${port}`,
		}, null, 2));
	});

	async function shutdown(signal: string): Promise<void> {
		console.log(`\nReceived ${signal}. Closing MindMesh web server.`);
		server.close(async () => {
			try {
				await services.close();
				process.exit(0);
			} catch (error) {
				console.error(error);
				process.exit(1);
			}
		});
	}

	process.on("SIGINT", () => shutdown("SIGINT"));
	process.on("SIGTERM", () => shutdown("SIGTERM"));
}

if (isMainModule(import.meta.url)) {
	main();
}

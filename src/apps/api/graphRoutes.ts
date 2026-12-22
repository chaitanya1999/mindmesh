import type { Express } from "express";
import { asyncRoute, parseDepth, parseLimit, parseSearchLimit } from "./routeSupport.ts";
import type { GraphResponses, RouteServices } from "./routeSupport.ts";

// /api/graph, /api/nodes/*, /api/relations/*: the approved graph for the main page, and the main page's edits,
// which are always stored as proposals.
export function registerGraphRoutes(app: Express, { graphStore, hitlService }: RouteServices, { withGraphSchema, withApprovedGraph }: GraphResponses): void {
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
}

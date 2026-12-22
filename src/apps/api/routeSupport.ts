import type { Request, RequestHandler, Response } from "express";
import type { MindMesh } from "../../bootstrap/createMindMesh.ts";
import { getScopeSettings } from "../../core/contracts/scope.ts";
import { httpError } from "../../shared/httpError.ts";

// Shared by the route files: async route wrapper, request parsing, and the graph wrappers of responses.

export const DEFAULT_GRAPH_LIMIT = 150;
const DEFAULT_SEARCH_LIMIT = 20;
const DEFAULT_NEIGHBORHOOD_DEPTH = 1;

// Wraps an async route so a rejected promise reaches the error handler (server.ts).
export type AsyncRoute = (handler: (req: Request, res: Response) => Promise<unknown>) => RequestHandler;

export const asyncRoute: AsyncRoute = (handler) => {
	return async (req, res, next) => {
		try {
			await handler(req, res);
		} catch (error) {
			next(error);
		}
	};
};

// Request bodies are parsed JSON or form fields.
export type Body = Record<string, unknown> | undefined;

export function parseLimit(value: unknown): number {
	return Math.max(1, Math.min(Number(value) || DEFAULT_GRAPH_LIMIT, 500));
}

export function parseSearchLimit(value: unknown): number {
	return Math.max(1, Math.min(Number(value) || DEFAULT_SEARCH_LIMIT, 100));
}

export function parseDepth(value: unknown): number {
	return Math.max(0, Math.min(Number(value) || DEFAULT_NEIGHBORHOOD_DEPTH, 4));
}

export function requireText(body: Body): string {
	const text = String(body?.text ?? "").trim();
	if (!text) {
		throw httpError("Text is required.", 400);
	}

	return text;
}

// The services the graph and HITL routes use.
export type RouteServices = Pick<MindMesh, "graphStore" | "hitlService">;

export type GraphResponses = ReturnType<typeof graphResponses>;

// Graph responses for the UI, built once per app.
export function graphResponses({ graphStore, hitlService }: RouteServices) {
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

	return { withGraphSchema, withApprovedGraph, hitlGraph };
}

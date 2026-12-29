import express from "express";
import type { NextFunction, Request, Response } from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getConfig, describeRuntime, PROJECT_ROOT } from "../../core/config.ts";
import { buildTriplets } from "../../core/proposals/proposalPreview.ts";
import { createMindMesh } from "../../bootstrap/createMindMesh.ts";
import type { MindMesh } from "../../bootstrap/createMindMesh.ts";
import type { AdminSessions } from "../../core/admin/adminAuth.ts";
import type { AdminAuditLog } from "../../core/admin/auditLog.ts";
import { isMainModule } from "../../shared/process.ts";
import { registerAdminRoutes } from "./adminRoutes.ts";
import { registerGraphRoutes } from "./graphRoutes.ts";
import { registerHitlRoutes } from "./hitlRoutes.ts";
import { buildIngestText, ingestUpload } from "./uploads.ts";
import { DEFAULT_GRAPH_LIMIT, asyncRoute, graphResponses, requireText } from "./routeSupport.ts";
import type { Body } from "./routeSupport.ts";
import { readEditableGraphSchema, saveEditableGraphSchema } from "../../core/schema/graphSchema.ts";
import { httpError } from "../../shared/httpError.ts";

// HTTP layer only: request parsing, file uploads, and response shapes; the graph, HITL and admin routes live in their own
// files (graphRoutes.ts, hitlRoutes.ts, adminRoutes.ts), document uploads in uploads.ts. HITL decisions live in HitlService,
// graph writes in GraphWriteService.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// The browser app (src/apps/web), served as static files.
const publicDir = path.join(__dirname, "..", "web");
const DEFAULT_JOB_DEPTH = 2;
const port = Number(process.env.KG_WEB_PORT || process.env.PORT || 3000);

// Errors may carry an HTTP status and `expose` (show the message even for a 5xx).
type HttpError = Error & { status?: number; expose?: boolean };

// What createApp() needs: the MindMesh services, plus admin route options in tests (sessions, audit log).
export type AppServices = MindMesh & { adminRouteOptions?: { sessions?: AdminSessions; auditLog?: AdminAuditLog } };

function parseJobDepth(value: unknown): number {
	return Math.max(0, Math.min(Number(value) || DEFAULT_JOB_DEPTH, 4));
}

function optionalSessionId(body: Body): string | undefined {
	const text = String(body?.sessionId ?? "").trim();
	return text || undefined;
}

function optionalMemoryMessages(body: Body): unknown[] {
	return Array.isArray(body?.memoryMessages) ? body.memoryMessages : [];
}

function requireIngestUserName(req: Request): string {
	const userName = String(req.body?.userName ?? "").trim();
	if (!userName) {
		throw httpError("User name is required for ingestion.", 400);
	}

	return userName;
}

// Builds the Express app without listening, so tests can start it with in-memory stores.
export function createApp(services: AppServices): express.Express {
	const { config, graphStore, hitlService, ragService, jobsService, adminService } = services;
	const app = express();
	const responses = graphResponses(services);
	const { withGraphSchema } = responses;

	app.use(express.json({ limit: "25mb" }));
	app.use(express.static(publicDir));

	// Approved graph and main-page edits (always proposals): graphRoutes.ts.
	registerGraphRoutes(app, services, responses);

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

	// HITL proposals and direct reviewer edits: hitlRoutes.ts.
	registerHitlRoutes(app, services, responses);

	app.post("/api/ingest", ingestUpload, asyncRoute(async (req, res) => {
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
	// Relative paths in config.json (prompts, schema, logs) mean the repository, wherever the server was started.
	process.chdir(PROJECT_ROOT);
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

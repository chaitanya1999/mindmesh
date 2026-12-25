// Admin panel: authentication, password re-entry for destructive actions, and each admin feature, over the
// real web app with in-memory stores.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { AdminSessions, hashPassword, verifyPassword } from "../src/core/admin/adminAuth.ts";
import { createApp } from "../src/apps/api/server.ts";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Express } from "express";
import type { GraphNode, GraphRelation } from "../src/core/contracts/records.ts";
import type { PendingProposal } from "../src/core/proposals/hitlService.ts";
import { createTestServices, node, records, relation } from "./helpers/testServices.ts";
import type { JsonResponse } from "./helpers/testServices.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PASSWORD = "correct horse battery";
const services = await createTestServices({ mode: "hitl", adminPassword: PASSWORD });
const auditFile = path.join(services.directory, "admin-audit.log");

// An audit log entry as GET /api/admin/audit returns it.
type AuditEntry = { action: string; ok: boolean; details: Record<string, unknown> };

// An HTTP client that keeps the admin session cookie, like a browser.
async function startAdminHttp(app: Express) {
	const server = await new Promise<Server>((resolve) => {
		const listening = app.listen(0, () => resolve(listening));
	});
	const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	let cookie = "";
	async function request(method: string, url: string, body?: unknown): Promise<JsonResponse & { headers: Headers; setCookie: string | null }> {
		const response = await fetch(baseUrl + url, {
			method,
			headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}) },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		const setCookie = response.headers.get("set-cookie");
		if (setCookie) {
			cookie = setCookie.split(";")[0] ?? "";
		}
		return { status: response.status, headers: response.headers, setCookie, body: await response.json().catch(() => null) };
	}
	return {
		get: (url: string) => request("GET", url),
		post: (url: string, body?: unknown) => request("POST", url, body ?? {}),
		login: (password = PASSWORD) => request("POST", "/api/admin/login", { password }),
		forgetCookie: () => {
			cookie = "";
		},
		close: () => new Promise<void>((resolve) => server.close(() => resolve())),
	};
}

async function seedGraph({ nodes = [], relations = [] }: { nodes?: GraphNode[]; relations?: GraphRelation[] }) {
	services.graphStore.seed({ nodes, relations });
	await services.vectorStore.upsertGraphIndex({ nodes, relations });
}

// Stores a proposal (the services run in hitl mode) and returns it.
async function propose(text: string, ...lines: string[]): Promise<PendingProposal> {
	const result = await services.hitlService.submitRecords({ graphRecords: records(...lines), text, userName: "author", source: "mcp" });
	assert.ok("hitlNote" in result, "hitl mode stores a proposal");
	return result;
}

let http: Awaited<ReturnType<typeof startAdminHttp>>;
before(async () => {
	http = await startAdminHttp(createApp(services));
});
after(async () => {
	await http.close();
	services.cleanUp();
});
beforeEach(async () => {
	services.reset();
	await http.login();
});

describe("admin password hashing", () => {
	it("stores a salted scrypt hash and verifies only the right password", () => {
		const first = hashPassword(PASSWORD);
		const second = hashPassword(PASSWORD);
		assert.match(first, /^scrypt\$16384\$8\$1\$/);
		assert.notEqual(first, second, "salted");
		assert.equal(verifyPassword(PASSWORD, first), true);
		assert.equal(verifyPassword("wrong password!", first), false);
		assert.equal(verifyPassword(PASSWORD, "not-a-hash"), false);
		assert.throws(() => hashPassword("short"), /at least 10 characters/);
	});

	it("kg:admin:password writes only the hash into config.json, keeping placeholders and CRLF", () => {
		const configPath = path.join(services.directory, "config.cli.json");
		fs.writeFileSync(configPath, "{\r\n\t\"llm\": {\r\n\t\t\"apiKey\": \"{{API_KEY}}\"\r\n\t}\r\n}\r\n");

		const run = spawnSync(process.execPath, [path.join(ROOT, "src/apps/cli/adminPassword.ts"), "--stdin", "--config", configPath], { input: `${PASSWORD}\n`, encoding: "utf8" });

		assert.equal(run.status, 0, run.stderr);
		const raw = fs.readFileSync(configPath, "utf8");
		assert.ok(!raw.includes(PASSWORD), "the plain password is not stored");
		assert.ok(raw.includes("\"{{API_KEY}}\"") && raw.includes("\r\n"), "placeholders and line endings kept");
		assert.equal(verifyPassword(PASSWORD, JSON.parse(raw).admin.passwordHash), true);

		const tooShort = spawnSync(process.execPath, [path.join(ROOT, "src/apps/cli/adminPassword.ts"), "--stdin", "--config", configPath], { input: "short\n", encoding: "utf8" });
		assert.notEqual(tooShort.status, 0);
		assert.equal(verifyPassword(PASSWORD, JSON.parse(fs.readFileSync(configPath, "utf8")).admin.passwordHash), true, "a rejected password leaves the old hash");
	});

	it("kg:admin:password keeps spaces in the password and the file's indentation", () => {
		const configPath = path.join(services.directory, "config.spaces.json");
		fs.writeFileSync(configPath, "{\n  \"llm\": {\n    \"provider\": \"hub\"\n  }\n}\n");
		const spaced = `  ${PASSWORD}  `;

		const run = spawnSync(process.execPath, [path.join(ROOT, "src/apps/cli/adminPassword.ts"), "--stdin", "--config", configPath], { input: `${spaced}\r\n`, encoding: "utf8" });

		assert.equal(run.status, 0, run.stderr);
		const raw = fs.readFileSync(configPath, "utf8");
		assert.ok(raw.startsWith("{\n  \"llm\": {\n    \"provider\""), "two-space indentation kept");
		const hash = JSON.parse(raw).admin.passwordHash;
		assert.equal(verifyPassword(spaced, hash), true, "the password is stored exactly as typed");
		assert.equal(verifyPassword(PASSWORD, hash), false);
	});
});

describe("admin access", () => {
	it("needs a session for everything but status and login", async () => {
		http.forgetCookie();
		assert.deepEqual((await http.get("/api/admin/status")).body, { configured: true, authenticated: false });
		assert.equal((await http.get("/api/admin/overview")).status, 401);
		assert.equal((await http.post("/api/admin/query/cypher", { cypher: "RETURN 1" })).status, 401);
		assert.equal((await http.post("/api/admin/reindex", {})).status, 401);
		assert.equal((await http.post("/api/admin/consistency/repair", {})).status, 401);
	});

	it("logs in with the password and sets an HttpOnly, SameSite=Strict cookie scoped to the admin API", async () => {
		http.forgetCookie();
		assert.equal((await http.login("wrong password!!")).status, 401);

		const login = await http.login();
		assert.equal(login.status, 200);
		assert.match(String(login.setCookie), /HttpOnly/);
		assert.match(String(login.setCookie), /SameSite=Strict/);
		assert.match(String(login.setCookie), /Path=\/api\/admin/);
		assert.equal((await http.get("/api/admin/status")).body.authenticated, true);
		assert.equal((await http.get("/api/admin/overview")).status, 200);
	});

	it("logout ends the session", async () => {
		await http.post("/api/admin/logout");
		assert.equal((await http.get("/api/admin/overview")).status, 401);
	});

	it("locks an address out after repeated wrong passwords", async () => {
		const lockedApp = await startAdminHttp(createApp({ ...services, adminRouteOptions: { sessions: new AdminSessions({ maxFailures: 3 }) } }));
		try {
			for (let attempt = 0; attempt < 3; attempt += 1) {
				assert.equal((await lockedApp.login("wrong password!!")).status, 401);
			}
			const blocked = await lockedApp.login();
			assert.equal(blocked.status, 429, "even the right password is refused during the lockout");
			assert.match(blocked.body.error, /Too many wrong passwords/);
		} finally {
			await lockedApp.close();
		}
	});

	it("expires sessions", async () => {
		let now = 0;
		const sessions = new AdminSessions({ sessionMinutes: 30, now: () => now });
		const { token } = sessions.create();
		assert.equal(sessions.isValid(token), true);
		now += 31 * 60 * 1000;
		assert.equal(sessions.isValid(token), false);
	});

	it("is disabled until a password is set", async () => {
		const unconfigured = await createTestServices({ mode: "hitl" });
		const plain = await startAdminHttp(createApp(unconfigured));
		try {
			assert.deepEqual((await plain.get("/api/admin/status")).body, { configured: false, authenticated: false });
			const login = await plain.login();
			assert.equal(login.status, 503);
			assert.match(login.body.error, /kg:admin:password/);
		} finally {
			await plain.close();
			unconfigured.cleanUp();
		}
	});
});

describe("admin overview", () => {
	it("reports Neo4j counts, Chroma collections with roles, pending proposals, and schema health", async () => {
		await seedGraph({ nodes: [node("a_screen", "screen"), node("b_api", "api"), node("w", "gadget")], relations: [relation("a_screen", "uses", "b_api")] });
		await propose("something new", "NODE_CREATE|c_screen|C|screen|||");
		await (await services.vectorStore.client.getOrCreateCollection({ name: "old_smoke_leftover" })).upsert({ ids: ["x"], documents: ["x"] });

		const { body } = await http.get("/api/admin/overview");

		assert.deepEqual(body.neo4j.totals, { nodes: 3, relations: 1 });
		assert.ok(body.neo4j.nodeTypes.some((row: { type: string; count: number }) => row.type === "screen" && row.count === 1));
		const roles = Object.fromEntries(body.chroma.collections.map((collection: { name: string; role: string }) => [collection.name, collection.role]));
		assert.equal(roles.test_nodes, "nodes");
		assert.equal(roles.test_proposals, "proposals");
		assert.equal(roles.old_smoke_leftover, "other");
		assert.equal(body.proposals.pending, 1);
		assert.deepEqual(body.schemaHealth.unapprovedTypesInGraph.nodeTypes, [{ type: "gadget", count: 1 }]);
		assert.ok(body.schemaHealth.unusedNodeTypes.includes("person"));
		assert.equal(body.runtime.ingestMode, "hitl");
	});
});

describe("admin destructive actions", () => {
	beforeEach(async () => {
		await seedGraph({ nodes: [node("a_screen", "screen"), node("b_api", "api")], relations: [relation("a_screen", "uses", "b_api")] });
		await propose("keep me", "NODE_CREATE|c_screen|C|screen|||");
	});

	it("refuse without the password, with a wrong password, or without the confirmation word", async () => {
		assert.equal((await http.post("/api/admin/wipe", { target: "graph", confirm: "DELETE" })).status, 401);
		assert.equal((await http.post("/api/admin/wipe", { target: "graph", confirm: "DELETE", password: "wrong password!!" })).status, 401);
		const noWord = await http.post("/api/admin/wipe", { target: "graph", password: PASSWORD, confirm: "delete" });
		assert.equal(noWord.status, 400);
		assert.match(noWord.body.error, /Type DELETE/);
		assert.equal(services.graphStore.nodes.size, 2, "nothing was deleted");
	});

	it("wipe graph deletes graph data and its vectors, keeping proposals", async () => {
		const result = await http.post("/api/admin/wipe", { target: "graph", password: PASSWORD, confirm: "DELETE" });

		assert.equal(result.status, 200);
		assert.equal(result.body.graph.deletedNodes, 2);
		assert.equal(services.graphStore.nodes.size, 0);
		assert.deepEqual(services.vectorStore.ids("test_nodes"), []);
		assert.equal((await services.hitlService.listProposals({ limit: 5 })).total, 1);
	});

	it("wipe proposals deletes only the proposal collection", async () => {
		await http.post("/api/admin/wipe", { target: "proposals", password: PASSWORD, confirm: "DELETE" });

		assert.equal((await services.hitlService.listProposals({ limit: 5 })).total, 0);
		assert.equal(services.graphStore.nodes.size, 2);
	});

	it("wipe vectors keeps the graph; reindex rebuilds the vectors from it", async () => {
		await http.post("/api/admin/wipe", { target: "vectors", password: PASSWORD, confirm: "DELETE" });
		assert.equal(services.graphStore.nodes.size, 2);
		assert.deepEqual(services.vectorStore.ids("test_nodes"), []);

		// Reindex only rebuilds derived vectors: the session is enough, and it is still audited.
		const reindex = await http.post("/api/admin/reindex", {});

		assert.equal(reindex.body.nodes, 2);
		assert.deepEqual(services.vectorStore.ids("test_nodes").sort(), ["node:a_screen", "node:b_api"]);
		assert.equal(services.vectorStore.ids("test_relations").length, 1);
		const entries = (await http.get("/api/admin/audit")).body.entries;
		assert.ok(entries.some((entry: AuditEntry) => entry.action === "reindex_vectors" && entry.ok === true));
	});

	it("wipe all deletes graph, vectors, and proposals; unknown targets are refused", async () => {
		assert.equal((await http.post("/api/admin/wipe", { target: "everything", password: PASSWORD, confirm: "DELETE" })).status, 400);

		await http.post("/api/admin/wipe", { target: "all", password: PASSWORD, confirm: "DELETE" });

		assert.equal(services.graphStore.nodes.size, 0);
		assert.deepEqual(services.vectorStore.ids("test_nodes"), []);
		assert.equal((await services.hitlService.listProposals({ limit: 5 })).total, 0);
	});
});

describe("admin maintenance", () => {
	it("consistency finds records without vectors and vectors without records; repair fixes both", async () => {
		services.graphStore.seed({ nodes: [node("no_vector", "screen")] });
		await services.vectorStore.upsertGraphIndex({ nodes: [node("ghost", "screen")], relations: [] });

		const report = (await http.get("/api/admin/consistency")).body;
		assert.equal(report.inSync, false);
		assert.deepEqual(report.nodesWithoutVector.sample, ["node:no_vector"]);
		assert.deepEqual(report.vectorsWithoutNode.sample, ["node:ghost"]);

		const repaired = await http.post("/api/admin/consistency/repair", {});

		assert.equal(repaired.body.indexedNodes, 1);
		assert.equal(repaired.body.deletedNodeVectors, 1);
		assert.equal(repaired.body.inSync, true);
		assert.equal((await http.get("/api/admin/consistency")).body.inSync, true);
	});

	it("backup downloads the graph and every pending proposal", async () => {
		await seedGraph({ nodes: [node("a_screen", "screen")] });
		await propose("pending input", "NODE_CREATE|c_screen|C|screen|||");

		const backup = await http.get("/api/admin/backup");

		assert.match(String(backup.headers.get("content-disposition")), /attachment; filename="mindmesh-backup-.*\.json"/);
		assert.equal(backup.body.format, "mindmesh-backup");
		assert.deepEqual(backup.body.graph.nodes.map((item: { id: string }) => item.id), ["node:a_screen"]);
		assert.equal(backup.body.proposals.length, 1);
		assert.equal(backup.body.proposals[0].userInput, "pending input");
		assert.match(backup.body.proposals[0].llmResponse, /NODE_CREATE\|c_screen/);
		assert.equal(backup.body.version, 2);
		assert.deepEqual(backup.body.schema.nodeTypes.map((type: { name: string }) => type.name), services.readSchema().nodeTypes.map((type) => type.name).sort());
	});

	describe("restore", () => {
		const restore = (backup: unknown, confirmation: { password?: string; confirm: string } = { password: PASSWORD, confirm: "DELETE" }) => http.post("/api/admin/restore", { backup, ...confirmation });
		const graphState = async () => {
			const { nodes, relations } = await services.graphStore.getGraphSnapshot(100);
			const byId = (left: { id: string }, right: { id: string }) => left.id.localeCompare(right.id);
			return { nodes: nodes.sort(byId), relations: relations.sort(byId) };
		};

		// A graph, a proposal with reviewer notes, and a schema with an extra type; returns the downloaded backup.
		async function backedUpState() {
			fs.writeFileSync(services.schemaPath, `${JSON.stringify({ ...services.readSchema(), nodeTypes: [...services.readSchema().nodeTypes, { name: "flow", description: "A flow." }] }, null, "\t")}\n`);
			await seedGraph({
				nodes: [{ ...node("roofing_a_screen", "screen", "A", "Screen A."), scope: ["bu:roofing"] }, node("b_api", "api")],
				relations: [relation("roofing_a_screen", "uses", "b_api", "calls on save")],
			});
			const proposal = await propose("pending input", "NODE_CREATE|c_screen|C|screen|||", "NODE_UPDATE|b_api|B|api|||AMBIGUITY: which API?");
			await services.hitlService.saveReviewerNotes({ noteId: proposal.hitlNote.id, reviewerNotes: "check the API" });
			return (await http.get("/api/admin/backup")).body;
		}

		it("replaces schema, graph, vectors and proposals with the backup", async () => {
			const backup = await backedUpState();
			const before = await graphState();
			const [proposalBefore] = await services.proposalStorage.listNotes({ status: "pending", limit: 0 });
			// Changes after the backup, which the restore must undo.
			services.reset();
			await seedGraph({ nodes: [node("later_screen", "screen")] });
			await propose("later input", "NODE_CREATE|d_screen|D|screen|||");

			const result = await restore(backup);

			assert.equal(result.status, 200, JSON.stringify(result.body));
			assert.deepEqual(result.body.deleted, { nodes: 1, relations: 0, proposals: 1 });
			assert.deepEqual(result.body.restored, { schema: true, nodes: 2, relations: 1, proposals: 1 });
			assert.deepEqual(await graphState(), before, "same fields, scopes and timestamps");
			assert.ok(services.readSchema().nodeTypes.some((type) => type.name === "flow"));
			assert.equal((await http.get("/api/admin/consistency")).body.inSync, true, "vectors indexed from the restored graph");
			const proposals = await services.proposalStorage.listNotes({ status: "pending", limit: 0 });
			assert.equal(proposals.length, 1);
			for (const field of ["id", "userName", "source", "createdAt", "userInput", "llmResponse", "reviewerNotes"] as const) {
				assert.equal(proposals[0]?.[field], proposalBefore?.[field], field);
			}
			assert.equal(proposals[0].ambiguityCount, 1, "list counts recomputed from the text");
			const audit = (await http.get("/api/admin/audit")).body.entries;
			assert.ok(audit.some((entry: AuditEntry) => entry.action === "restore" && entry.ok === true));
		});

		it("needs the password and the confirmation word", async () => {
			const backup = await backedUpState();
			assert.equal((await restore(backup, { confirm: "DELETE" })).status, 401);
			assert.equal((await restore(backup, { password: PASSWORD, confirm: "delete" })).status, 400);
		});

		it("refuses a bad file without changing anything", async () => {
			const backup = await backedUpState();
			const before = await graphState();
			const schemaBefore = services.readSchema();
			const broken = [
				[{ ...backup, version: 1, schema: undefined }, /version 1 cannot be restored/],
				[{ ...backup, format: "other" }, /Not a MindMesh backup/],
				[{ ...backup, schema: [] }, /schema is invalid/],
				[{ ...backup, graph: { ...backup.graph, relations: [{ ...backup.graph.relations[0], targetId: "node:gone" }] } }, /targetId node:gone is not a node in the backup/],
				[{ ...backup, graph: { ...backup.graph, nodes: [...backup.graph.nodes, { ...backup.graph.nodes[0], id: "node:other" }] } }, /id must be node:<name>/],
				[{ ...backup, proposals: [{ id: "" }] }, /proposal 1: id is empty; proposal 1 \(\): llmResponse must be text/],
			];
			for (const [file, message] of broken) {
				const result = await restore(file);
				assert.equal(result.status, 400, JSON.stringify(result.body));
				assert.match(result.body.error, message);
			}
			assert.deepEqual(await graphState(), before);
			assert.deepEqual(services.readSchema(), schemaBefore);
			assert.equal((await services.proposalStorage.listNotes({ status: "pending", limit: 0 })).length, 1);
		});
	});

	it("query console runs read-only Cypher and vector matches across selected collections", async () => {
		services.graphStore.readQueryHandler = async (cypher) => ({ columns: ["n"], rows: [{ n: cypher.length }], truncated: false });
		await seedGraph({ nodes: [node("a_screen", "screen", "A Screen")] });
		await propose("pending text", "NODE_CREATE|c_screen|C|screen|||");

		const cypher = await http.post("/api/admin/query/cypher", { cypher: "MATCH (n) RETURN count(n)" });
		assert.equal(cypher.body.rows[0].n, "MATCH (n) RETURN count(n)".length);

		const vector = await http.post("/api/admin/query/vector", { query: "screen", collections: ["test_nodes", "test_proposals", "missing_collection"], topK: 3 });
		const byName = Object.fromEntries(vector.body.results.map((result: { collection: string }) => [result.collection, result]));
		assert.equal(byName.test_nodes.matches[0].id, "node:a_screen");
		assert.equal(byName.test_nodes.role, "nodes");
		assert.equal(byName.test_proposals.matches.length, 1);
		assert.match(byName.missing_collection.error, /not found/);
		assert.equal((await http.post("/api/admin/query/vector", { query: "screen", collections: [] })).status, 400);
	});

	it("writes an audit log without passwords", async () => {
		await http.login("wrong password!!");
		await http.login();
		await http.post("/api/admin/wipe", { target: "vectors", password: PASSWORD, confirm: "DELETE" });

		const entries = (await http.get("/api/admin/audit")).body.entries;
		assert.ok(entries.some((entry: AuditEntry) => entry.action === "wipe" && entry.ok === true && entry.details.target === "vectors"));
		assert.ok(entries.some((entry: AuditEntry) => entry.action === "password_rejected"));
		assert.ok(entries.some((entry: AuditEntry) => entry.action === "login"));
		assert.ok(!fs.readFileSync(auditFile, "utf8").includes(PASSWORD), "no password in the audit log");
	});
});

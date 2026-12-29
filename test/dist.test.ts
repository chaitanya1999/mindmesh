// dist/ (scripts/buildDist.ts) runs with Node alone: it is built into a temporary folder that has no node_modules
// above it, and both servers are started there as a user would start them, with the graph and the proposals in SQLite.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { buildDist } from "../scripts/buildDist.ts";
import { hashPassword } from "../src/core/admin/adminAuth.ts";
import { docxWithText, pdfWithText } from "./helpers/documents.ts";
import { node, relation } from "./helpers/testServices.ts";
import type { JsonResponse } from "./helpers/testServices.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PASSWORD = "dist-test-password";
const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "mindmesh-dist-"));
const children: ChildProcess[] = [];

// A stand-in LLM (Ollama's API) that keeps what it was asked and then fails, so an ingest in the web UI ends there.
const asked: string[] = [];
const llm = http.createServer((request, response) => {
	let body = "";
	request.on("data", (chunk) => { body += chunk; });
	request.on("end", () => {
		asked.push(body);
		response.writeHead(500).end();
	});
});

// The example config, with the graph in SQLite, the stand-in LLM and addresses nothing listens on.
function writeConfig({ vector }: { vector: boolean }): void {
	const config = JSON.parse(fs.readFileSync(path.join(REPO, "config.example.json"), "utf8"));
	config.llm = { provider: "ollama", ollama: { baseUrl: `http://127.0.0.1:${(llm.address() as AddressInfo).port}`, model: "m" } };
	config.graph.provider = "sqlite";
	config.graph.neo4j.uri = "bolt://127.0.0.1:1";
	config.vector.chroma.path = "http://127.0.0.1:1";
	config.embedding = { provider: "chroma" };
	config.ingestion.mode = "hitl";
	config.admin = { passwordHash: hashPassword(PASSWORD) };
	config.search.vector = vector;
	fs.writeFileSync(path.join(root, "config.json"), JSON.stringify(config));
}

function start(script: string, env: Record<string, string> = {}) {
	// Started from another folder, as an IDE does; without the schema file and the prompts a server does not start.
	const child = spawn(process.execPath, [path.join(root, "dist", "server", script)], { cwd: os.tmpdir(), env: { ...process.env, ...env } });
	children.push(child);
	const output = { stdout: "", stderr: "" };
	child.stdout.on("data", (chunk) => { output.stdout += chunk; });
	child.stderr.on("data", (chunk) => { output.stderr += chunk; });
	return { child, output };
}

// An MCP client for the packed server, as far as these tests need one.
async function startMcp() {
	const { child, output } = start("mcp.js");
	let nextId = 0;
	const send = (message: Record<string, unknown>) => child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
	const request = async (method: string, params: Record<string, unknown> = {}) => {
		nextId += 1;
		const id = nextId;
		send({ id, method, params });
		const find = () => output.stdout.split("\n").filter((line) => line.endsWith("}")).map((line) => JSON.parse(line)).find((message) => message.id === id);
		await waitFor(`the reply to ${method}`, output, () => Boolean(find()));
		return find().result;
	};
	const callTool = async (name: string, args: Record<string, unknown> = {}) => {
		const result = await request("tools/call", { name, arguments: args });
		assert.ok(!result.isError, `${name}: ${result.content?.[0]?.text}`);
		return JSON.parse(result.content[0].text);
	};
	const { serverInfo } = await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
	assert.equal(serverInfo.name, "mindmesh");
	send({ method: "notifications/initialized" });
	return { child, request, callTool };
}

async function startWeb() {
	const port = await freePort();
	const { child, output } = start("web.js", { KG_WEB_PORT: String(port) });
	await waitFor("start", output, () => output.stdout.includes("MindMesh web server started."));
	return { child, output, baseUrl: `http://127.0.0.1:${port}` };
}

async function waitFor(what: string, output: { stdout: string; stderr: string }, done: () => boolean): Promise<void> {
	const deadline = Date.now() + 15_000;
	while (!done()) {
		assert.ok(Date.now() < deadline, `${what} did not happen.\n${output.stdout}\n${output.stderr}`);
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
}

async function stop(child: ChildProcess): Promise<void> {
	if (child.exitCode === null && child.signalCode === null) {
		const exited = once(child, "exit");
		child.kill();
		await exited;
	}
}

async function freePort(): Promise<number> {
	const server = http.createServer().listen(0);
	await once(server, "listening");
	const { port } = server.address() as AddressInfo;
	server.close();
	await once(server, "close");
	return port;
}

before(async () => {
	llm.listen(0, "127.0.0.1");
	await once(llm, "listening");
	await buildDist(path.join(root, "dist"));
	// What a clone of the repository has beside dist/.
	fs.cpSync(path.join(REPO, "prompts"), path.join(root, "prompts"), { recursive: true });
	fs.mkdirSync(path.join(root, "schema"));
	fs.copyFileSync(path.join(REPO, "schema", "graphSchema.example.json"), path.join(root, "schema", "graphSchema.json"));
	writeConfig({ vector: false });
});

after(async () => {
	// Windows keeps the SQLite file locked until the servers have exited.
	await Promise.all(children.map(stop));
	llm.close();
	fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe("dist without node_modules", () => {
	it("the MCP server starts, offers what a SQLite graph can do, and creates both database files", async () => {
		const { child, request, callTool } = await startMcp();
		const tools = (await request("tools/list")).tools.map((tool: { name: string }) => tool.name);
		for (const name of ["search_context", "search_nodes", "find_paths", "get_ingest_prompt", "submit_ingest", "list_proposals"]) {
			assert.ok(tools.includes(name), `${name} is missing`);
		}
		assert.ok(!tools.includes("query_cypher"), "SQLite has no Cypher");
		assert.equal((await callTool("list_proposals")).total, 0);
		// Found from the repository root, not from dist/ or the working directory.
		assert.ok(fs.existsSync(path.join(root, "data", "appdata", "mindmesh.db")));
		assert.ok(fs.existsSync(path.join(root, "data", "graph", "graph.db")));
		await stop(child);
	});

	it("what an agent submits over MCP and a person approves in the web UI is found over MCP", async () => {
		const [mcp, web] = await Promise.all([startMcp(), startWeb()]);
		const post = async (address: string, body: unknown) => {
			const response = await fetch(web.baseUrl + address, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
			assert.ok(response.ok, `${address}: ${response.status} ${await response.clone().text()}`);
			return response.json();
		};
		const noScope = { bu: "", module: "" };
		const text = "The Visit Screen uses the Permit Check service, which calls the City Registry.";
		assert.equal((await mcp.callTool("get_ingest_prompt", { text, scope: noScope })).ingestionMode, "hitl");
		const proposal = await mcp.callTool("submit_ingest", {
			records: [
				"<start#$#$>",
				"NODE_TYPE_SUGGESTION|screen|A screen.|Named in the text.",
				"NODE_TYPE_SUGGESTION|api|A service.|Named in the text.",
				"RELATION_TYPE_SUGGESTION|uses|Source uses target.|Named in the text.",
				"NODE_CREATE|visit_screen|VisitScreen|screen|Shows a visit.||",
				"NODE_CREATE|permit_check|PermitCheck|api|Runs before a visit is booked.||",
				"NODE_CREATE|city_registry|City Registry|api|Holds every permit.||",
				"RELATION_CREATE|visit_screen|permit_check|uses|on save|||",
				"RELATION_CREATE|permit_check|city_registry|uses|nightly|||",
				"</end#$#$>",
			].join("\n"),
			text,
			scope: noScope,
			author: "tester",
		});
		assert.equal(proposal.applied, false);
		assert.deepEqual((await mcp.callTool("search_nodes", { query: "permit" })).results, [], "nothing is in the graph before the approval");
		assert.equal((await mcp.callTool("search_proposals", { query: "registry" })).results[0].id, proposal.id);

		await post(`/api/hitl/notes/${encodeURIComponent(proposal.id)}/approve`, { reviewedBy: "reviewer" });

		const found = (await mcp.callTool("search_nodes", { query: "permit" })).results.map((item: { id: string }) => item.id);
		assert.equal(found[0], "node:permit_check");
		const { context } = await mcp.callTool("search_context", { query: "What does the visit screen use?" });
		assert.match(context, /City Registry/, "two relations away from the entry node");
		const { paths } = await mcp.callTool("find_paths", { from: "visit_screen", to: "city_registry" });
		assert.equal(paths.length, 1);
		assert.equal((await mcp.callTool("list_proposals")).total, 0);
		await Promise.all([stop(mcp.child), stop(web.child)]);
	});

	it("a backup taken from Neo4j restores into the SQLite graph", async () => {
		const web = await startWeb();
		const login = await fetch(`${web.baseUrl}/api/admin/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
		const headers = { "content-type": "application/json", cookie: login.headers.get("set-cookie")!.split(";")[0]! };
		const stamps = { createdAt: "2025-01-01T00:00:00.000Z", updatedAt: "2025-02-01T00:00:00.000Z" };
		const backup = {
			format: "mindmesh-backup",
			version: 2,
			exportedAt: stamps.updatedAt,
			source: { neo4jDatabase: "knowledge" },
			schema: { nodeTypes: [{ name: "screen", description: "A screen." }], relationshipTypes: [{ name: "uses", description: "Uses." }] },
			graph: {
				nodes: [{ ...node("intake", "screen", "Intake", "Zzquokka."), ...stamps }, { ...node("summary", "screen", "Summary"), ...stamps }],
				relations: [{ ...relation("intake", "uses", "summary", "daily"), ...stamps }],
				truncated: false,
			},
			proposals: [],
		};
		const response = await fetch(`${web.baseUrl}/api/admin/restore`, { method: "POST", headers, body: JSON.stringify({ backup, password: PASSWORD, confirm: "DELETE" }) });
		assert.equal(response.status, 200, await response.clone().text());
		const read = async (address: string): Promise<JsonResponse["body"]> => (await fetch(web.baseUrl + address, { headers })).json();
		const { graph } = await read("/api/admin/overview");
		assert.deepEqual([graph.name, graph.totals], ["SQLite", { nodes: 2, relations: 1 }]);
		assert.deepEqual((await read("/api/admin/backup")).graph, backup.graph);
		await stop(web.child);

		const mcp = await startMcp();
		assert.deepEqual((await mcp.callTool("search_nodes", { query: "zzquokka" })).results.map((item: { id: string }) => item.id), ["node:intake"]);
		await stop(mcp.child);
	});

	it("the web server serves the pages and reads uploaded PDF and Word files", async () => {
		const { child, output, baseUrl } = await startWeb();
		const get = (address: string) => fetch(baseUrl + address);

		for (const address of ["/", "/hitl", "/schema", "/jobs", "/admin", "/styles.css", "/app.bundle.js", "/api/schema", "/api/hitl/notes", "/api/graph"]) {
			assert.equal((await get(address)).status, 200, address);
		}

		// Loads each document reader: pdf-parse, mammoth (.docx) and word-extractor (.doc, which also reads this format).
		for (const [name, bytes] of [
			["a.pdf", pdfWithText("Quokkas read the pdf file.")],
			["b.docx", docxWithText("Quokkas read the docx file.")],
			["c.doc", docxWithText("Quokkas read the doc file.")],
		] as const) {
			const form = new FormData();
			form.append("userName", "tester");
			form.append("files", new Blob([bytes]), name);
			asked.length = 0;
			await fetch(`${baseUrl}/api/ingest`, { method: "POST", body: form });
			assert.match(asked.join(""), new RegExp(`Quokkas read the ${name.split(".")[1]} file\\.`), `${name}: ${output.stderr}`);
		}
		await stop(child);
	});

	it("names the package that is left out when Chroma is switched on", async () => {
		writeConfig({ vector: true });
		const { child, output } = start("mcp.js");
		await once(child, "exit");
		assert.match(output.stderr, /needs the npm package "chromadb"/);
	});
});

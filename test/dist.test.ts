// dist/ (scripts/buildDist.ts) runs with Node alone: it is built into a temporary folder that has no node_modules
// above it, and both servers are started there as a user would start them.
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
import { docxWithText, pdfWithText } from "./helpers/documents.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "mindmesh-dist-"));
const children: ChildProcess[] = [];

// A stand-in LLM (Ollama's API) that keeps what it was asked and then fails, so an ingest ends there and never
// reaches the graph store, which these tests do not have.
const asked: string[] = [];
const llm = http.createServer((request, response) => {
	let body = "";
	request.on("data", (chunk) => { body += chunk; });
	request.on("end", () => {
		asked.push(body);
		response.writeHead(500).end();
	});
});

// The example config, with the stand-in LLM and addresses nothing listens on.
function writeConfig({ vector }: { vector: boolean }): void {
	const config = JSON.parse(fs.readFileSync(path.join(REPO, "config.example.json"), "utf8"));
	config.llm = { provider: "ollama", ollama: { baseUrl: `http://127.0.0.1:${(llm.address() as AddressInfo).port}`, model: "m" } };
	config.graph.neo4j.uri = "bolt://127.0.0.1:1";
	config.vector.chroma.path = "http://127.0.0.1:1";
	config.embedding = { provider: "chroma" };
	config.ingestion.contextEnabled = false;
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
	it("the MCP server starts, lists its tools and reads proposals", async () => {
		const { child, output } = start("mcp.js");
		const send = (message: Record<string, unknown>) => child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
		const reply = async (id: number) => {
			const find = () => output.stdout.split("\n").filter((line) => line.endsWith("}")).map((line) => JSON.parse(line)).find((message) => message.id === id);
			await waitFor(`reply ${id}`, output, () => Boolean(find()));
			return find().result;
		};

		send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
		assert.equal((await reply(1)).serverInfo.name, "mindmesh");
		send({ method: "notifications/initialized" });
		send({ id: 2, method: "tools/list" });
		const tools = (await reply(2)).tools.map((tool: { name: string }) => tool.name);
		for (const name of ["search_context", "get_ingest_prompt", "submit_ingest", "list_proposals"]) {
			assert.ok(tools.includes(name), `${name} is missing`);
		}
		send({ id: 3, method: "tools/call", params: { name: "list_proposals", arguments: {} } });
		assert.match((await reply(3)).content[0].text, /"total": 0/);
		// Found from the repository root, not from dist/ or the working directory.
		assert.ok(fs.existsSync(path.join(root, "data", "appdata", "mindmesh.db")));
		await stop(child);
	});

	it("the web server serves the pages and reads uploaded PDF and Word files", async () => {
		const port = await freePort();
		const { child, output } = start("web.js", { KG_WEB_PORT: String(port) });
		await waitFor("start", output, () => output.stdout.includes("MindMesh web server started."));
		const get = (address: string) => fetch(`http://127.0.0.1:${port}${address}`);

		for (const address of ["/", "/hitl", "/schema", "/jobs", "/admin", "/styles.css", "/app.bundle.js", "/api/schema", "/api/hitl/notes"]) {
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
			await fetch(`http://127.0.0.1:${port}/api/ingest`, { method: "POST", body: form });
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

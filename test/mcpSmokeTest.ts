import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { PROJECT_ROOT, getConfig } from "../src/core/config.ts";
import type { Proposal } from "../src/core/contracts/records.ts";
import { createGraphStore } from "../src/adapters/graph/providerFactory.ts";
import { createVectorStore } from "../src/adapters/chroma/providerFactory.ts";
import { createAppDataStore } from "../src/adapters/sqlite/providerFactory.ts";
import { createMindMesh } from "../src/bootstrap/createMindMesh.ts";
import { ProposalStorage } from "../src/core/proposals/proposalStorage.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.join(__dirname, "..", "src", "apps", "mcp", "server.ts");
const SMOKE_SOURCE_NAME = "mcp_smoke_test_node";
const SMOKE_TARGET_NAME = "mcp_smoke_test_target";
// What the searches must find by half of a name (seedSearch()). The words exist nowhere else.
const SEARCH_NODES = [
	{ name: "mcp_smoke_test_search_node", label: "ZzquokkaLedger" },
	{ name: "mcp_smoke_test_search_target", label: "ZznumbatScreen" },
] as const;
const SEARCH_PROPOSAL_ID = "hitl:mcp-smoke-test-search";
let createdHitlNoteId: string | null = null;
// stdout must carry only MCP protocol messages; anything else breaks strict clients.
const nonJsonLines: string[] = [];

const child = spawn(process.execPath, [serverPath], {
	stdio: ["pipe", "pipe", "pipe"],
});

let buffer = "";
let nextId = 1;
// The results of this raw JSON-RPC client are read field by field below, so they stay untyped.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type RpcResult = any;
const pending = new Map<number, { resolve: (result: RpcResult) => void; reject: (error: Error) => void; method: string }>();

function send(method: string, params: object = {}): Promise<RpcResult> {
	const id = nextId++;
	const message = JSON.stringify({ jsonrpc: "2.0", id, method, params });
	child.stdin.write(`${message}\n`);
	return new Promise((resolve, reject) => {
		pending.set(id, { resolve, reject, method });
		setTimeout(() => {
			if (pending.has(id)) {
				pending.delete(id);
				reject(new Error(`Timeout waiting for response to ${method}`));
			}
		}, 30000);
	});
}

child.stdout.on("data", (chunk) => {
	buffer += chunk.toString();
	let newlineIndex;
	while ((newlineIndex = buffer.indexOf("\n")) !== -1) {
		const line = buffer.slice(0, newlineIndex).trim();
		buffer = buffer.slice(newlineIndex + 1);
		if (!line) continue;
		let message;
		try {
			message = JSON.parse(line);
		} catch {
			console.error("Non-JSON output from server:", line);
			nonJsonLines.push(line);
			continue;
		}
		if (message.id && pending.has(message.id)) {
			const { resolve, reject, method } = pending.get(message.id)!;
			pending.delete(message.id);
			if (message.error) {
				reject(new Error(`${method} failed: ${JSON.stringify(message.error)}`));
			} else {
				resolve(message.result);
			}
		}
	}
});

child.stderr.on("data", (chunk) => {
	console.error("[server stderr]", chunk.toString().trim());
});

child.on("exit", (code) => {
	console.error(`[server exited with code ${code}]`);
});

// Saves two nodes, a relation and a proposal, as an approval and an ingest would, for the server to find.
async function seedSearch(): Promise<{ bm25: boolean; vector: boolean }> {
	const services = await createMindMesh(getConfig(), { withLlm: false });
	try {
		const [source, target] = SEARCH_NODES;
		for (const { name, label } of SEARCH_NODES) {
			await services.graphWriteService.writeNode({ id: `node:${name}`, name, label, type: "screen", description: "A node created by the MCP smoke test.", scope: [] });
		}
		await services.graphWriteService.writeRelation({ id: "rel:mcp_smoke_test_search", sourceId: `node:${source.name}`, targetId: `node:${target.name}`, relation: "uses", information: "calls ZzwallabyQueue", description: "", scope: [] });
		await services.proposalStorage.create({
			id: SEARCH_PROPOSAL_ID,
			status: "pending",
			source: "mcp-smoke-test",
			userInput: "ZzbilbyReport is created by the MCP smoke test.",
			llmResponse: "",
			createdAt: new Date().toISOString(),
		} as Proposal);
		return services.graphSearch.settings;
	} finally {
		await services.close();
	}
}

async function main() {
	try {
		const search = await seedSearch();
		const init = await send("initialize", {
			protocolVersion: "2025-03-26",
			capabilities: {},
			clientInfo: { name: "mindmesh-smoke-test", version: "0.1.0" },
		});
		console.log("initialize OK:", init.serverInfo.name, init.serverInfo.version);
		console.log("capabilities:", JSON.stringify(init.capabilities));
		
		const tools = await send("tools/list");
		console.log("tools/list OK:", tools.tools.map((t: { name: string }) => t.name).join(", "));
		// "No scope" in the shape the ingest tools expect: "" or one empty value per scope dimension.
		const scopeSchema = tools.tools.find((t: { name: string }) => t.name === "get_ingest_prompt")?.inputSchema?.properties?.scope;
		const noScope = scopeSchema?.type === "object" ? Object.fromEntries(Object.keys(scopeSchema.properties ?? {}).map((name) => [name, ""])) : "";
		
		const resources = await send("resources/list");
		console.log("resources/list OK:", resources.resources.map((r: { uri: string }) => r.uri).join(", "));
		
		async function callTool(name: string, args: Record<string, unknown>) {
			const result = await send("tools/call", { name, arguments: args });
			if (result.isError) {
				throw new Error(`${name} returned error: ${result.content?.[0]?.text ?? "no message"}`);
			}
			return JSON.parse(result.content?.[0]?.text ?? "{}");
		}

		// The searches on the real stores. By words, half of a name finds the record; by meaning alone, it only has to
		// be among the results.
		for (const [tool, query, id] of [
			["search_nodes", "zzquokka", `node:${SEARCH_NODES[0].name}`],
			["search_relations", "zzwallaby", "rel:mcp_smoke_test_search"],
			["search_proposals", "zzbilby", SEARCH_PROPOSAL_ID],
		] as const) {
			const { results } = await callTool(tool, { query, limit: 50 });
			const found = results.find((item: { id: string }) => item.id === id);
			if (!found || (search.bm25 && !found.matchedBy.includes("text"))) {
				throw new Error(`${tool} did not find ${id} by "${query}" (${results.length} results).`);
			}
			console.log(`${tool} OK: found ${id} by "${query}" (${found.matchedBy.join(", ")})`);
		}

		const contextParsed = await callTool("search_context", { query: "What does the Booking screen use?" });
		console.log("search_context OK: context length =", contextParsed.context?.length ?? 0, "entryNodes =", contextParsed.entryNodes?.length ?? 0);

		const schemaParsed = await callTool("get_schema", {});
		console.log("get_schema OK: node types =", schemaParsed.nodeTypes?.length ?? 0, "totals =", JSON.stringify(schemaParsed.totals));

		const ingestParsed = await callTool("get_ingest_prompt", { scope: noScope, text: "Booking Screen uses Permit Verification API." });
		console.log("get_ingest_prompt OK: extractionSystemPrompt length =", ingestParsed.extractionSystemPrompt?.length ?? 0);
		console.log("get_ingest_prompt OK: retrievedNodes =", ingestParsed.retrievedNodes?.length ?? 0, "ingestionMode =", ingestParsed.ingestionMode);

		const schemaResult = await send("resources/read", { uri: "mindmesh://schema" });
		console.log("resources/read schema OK: text length =", schemaResult.contents?.[0]?.text?.length ?? 0);
		
		// submit_ingest uses throwaway nodes only; cleanUp() removes whatever it created
		// (graph data in auto mode, a pending HITL proposal in hitl mode).
		const applyResult = await send("tools/call", {
			name: "submit_ingest",
			arguments: {
				records: [
					"<start#$#$>",
					`NODE_CREATE|${SMOKE_SOURCE_NAME}|MCP Smoke Test Node|screen|A node created by the MCP smoke test.||`,
					`NODE_CREATE|${SMOKE_TARGET_NAME}|MCP Smoke Test Target|screen|A node created by the MCP smoke test.||`,
					`RELATION_CREATE|${SMOKE_SOURCE_NAME}|${SMOKE_TARGET_NAME}|uses|created for smoke test|||`,
					"</end#$#$>",
				].join("\n"),
				text: "MCP smoke test node uses the MCP smoke test target.",
				scope: noScope,
				author: "mcp-smoke-test",
				source: "mcp-smoke-test",
			},
		});
		if (applyResult.isError) {
			throw new Error(`submit_ingest returned error: ${applyResult.content?.[0]?.text ?? "no message"}`);
		}
		const applyParsed = JSON.parse(applyResult.content?.[0]?.text ?? "{}");
		createdHitlNoteId = applyParsed.id ?? null;
		console.log("submit_ingest OK: status =", applyParsed.status, "applied =", applyParsed.applied, "ref =", applyParsed.ref);
		console.log("submit_ingest OK: counts =", JSON.stringify(applyParsed.counts));

		if (applyParsed.applied) {
			const nodeResult = await send("resources/read", { uri: `mindmesh://nodes/node:${SMOKE_SOURCE_NAME}` });
			console.log("resources/read node OK: text length =", nodeResult.contents?.[0]?.text?.length ?? 0);
		} else {
			console.log("resources/read node skipped: records were stored as a HITL proposal, not applied.");
		}

		if (nonJsonLines.length > 0) {
			throw new Error(`the server wrote ${nonJsonLines.length} non-protocol line(s) to stdout`);
		}
		console.log("stdout OK: only MCP protocol messages");
		console.log("\nALL SMOKE TESTS PASSED");
	} catch (error) {
		console.error("\nSMOKE TEST FAILED:", error instanceof Error ? error.message : error);
		process.exitCode = 1;
	} finally {
		// Opening the app data store in the moment a killed process still holds it fails on Windows ("disk I/O error").
		if (child.exitCode === null && child.signalCode === null) {
			const exited = new Promise((resolve) => child.once("exit", resolve));
			child.kill();
			await exited;
		}
		try {
			await cleanUp();
		} catch (error) {
			console.error("Smoke test cleanup failed:", error instanceof Error ? error.message : error);
			process.exitCode = 1;
		}
		setTimeout(() => process.exit(process.exitCode ?? 0), 200);
	}
}

async function cleanUp() {
	const config = getConfig();
	const graphStore = await createGraphStore(config, { baseDir: PROJECT_ROOT });
	const vectorStore = await createVectorStore(config);
	const appDataStore = await createAppDataStore(config, { baseDir: PROJECT_ROOT });

	try {
		await new ProposalStorage({ appData: appDataStore, index: vectorStore }).delete([SEARCH_PROPOSAL_ID, ...(createdHitlNoteId ? [createdHitlNoteId] : [])]);

		const nodeIds = [SMOKE_SOURCE_NAME, SMOKE_TARGET_NAME, ...SEARCH_NODES.map(({ name }) => name)].map((name) => `node:${name}`);
		const relationIds = [];
		for (const nodeId of nodeIds) {
			const result = await graphStore.deleteNode(nodeId);
			relationIds.push(...(result.relationIds ?? []));
		}
		await vectorStore.deleteNodes(nodeIds);
		if (relationIds.length > 0) {
			await vectorStore.deleteRelations(relationIds);
		}
		console.log(`cleanup OK: removed smoke test nodes and proposals.`);
	} finally {
		await graphStore.close();
		await appDataStore.close();
	}
}

main();
// config.json search.bm25 / search.vector: the whole app with one of the two searches switched off.
import assert from "node:assert/strict";
import { after, beforeEach, describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { NoVectorStore } from "../src/adapters/chroma/noVectorStore.ts";
import { createVectorStore } from "../src/adapters/chroma/providerFactory.ts";
import { createMcpServer } from "../src/apps/mcp/server.ts";
import { createMindMesh } from "../src/bootstrap/createMindMesh.ts";
import type { MindMeshConfig } from "../src/core/contracts/config.ts";
import { createTestServices, records } from "./helpers/testServices.ts";
import type { TestServices } from "./helpers/testServices.ts";

type Refusal = Error & { status?: number };

// One approved node and one pending proposal.
async function ingestBoth(services: TestServices): Promise<void> {
	services.reset();
	services.ingestionService.ingestion.mode = "auto";
	services.llmProvider.nextResponse = records("NODE_CREATE|account_helper|AccountHelper|api|Checks permits.|");
	await services.hitlService.ingestText({ text: "AccountHelper checks permits.", source: "test", userName: "tester" });
	services.ingestionService.ingestion.mode = "hitl";
	services.llmProvider.nextResponse = records("NODE_CREATE|permit_error|PermitError|screen|Shown when a check fails.|");
	await services.hitlService.ingestText({ text: "PermitError is shown.", source: "test", userName: "tester" });
}

async function mcpClient(services: TestServices) {
	const client = new Client({ name: "mindmesh-test", version: "0.0.0" });
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	await createMcpServer({ ...services, llmProvider: null }).connect(serverTransport);
	await client.connect(clientTransport);
	const descriptions = new Map((await client.listTools()).tools.map((tool) => [tool.name, tool.description ?? ""]));
	return { client, descriptions };
}

describe("search.vector false: words only, no vector store", async () => {
	const services = await createTestServices({ search: { vector: false } });
	after(() => services.cleanUp());
	beforeEach(() => ingestBoth(services));

	it("Ask, ingest and the proposal search find by words", async () => {
		const retrieved = await services.ragService.retrieveContext({ query: "account helper", includeUnverifiedKnowledge: true });
		assert.deepEqual(retrieved.entryNodes.map((entry) => [entry.id, entry.matchedBy, entry.distance]), [["node:account_helper", ["text"], null]]);
		assert.equal((await services.proposalStorage.search("permit error", 5)).length, 1);
		assert.deepEqual((await services.ragService.retrieveContext({ query: "something unrelated" })).entryNodes, [], "vectors would always return something");
	});

	it("edits, approval and wipes work, and nothing reaches a vector store", async () => {
		const [pending] = await services.proposalStorage.listNotes();
		await services.hitlService.approve({ noteId: pending!.id, reviewedBy: "tester" });
		assert.ok(await services.graphStore.getNode("node:permit_error"));
		await services.graphWriteService.deleteNode("node:permit_error");
		assert.deepEqual((await services.adminService.wipe("all")).graph?.clearedCollections, []);
		assert.deepEqual(await services.vectorStore.listIndexIds(), { nodeIds: [], relationIds: [] }, "the test's own vector store was never used");
	});

	it("the admin panel refuses what needs vectors, before changing anything, and shows the rest", async () => {
		const { adminService } = services;
		assert.equal((await adminService.overview()).capabilities.vectorSearch, false);
		for (const action of [() => adminService.consistency(), () => adminService.repairVectorIndex(), () => adminService.reindexVectors(), () => adminService.wipe("vectors"), () => adminService.vectorMatch({ query: "x", collections: ["c"] })]) {
			await assert.rejects(action, (error: Refusal) => error.status === 501 && /switched off \(search\.vector in config\.json\)/.test(error.message));
		}
		const backup = await adminService.backup();
		const restored = await adminService.restore(JSON.parse(JSON.stringify(backup)));
		assert.deepEqual([restored.restored.nodes, restored.restored.proposals], [1, 1]);
		assert.equal((await services.proposalStorage.search("permit error", 5)).length, 1, "restored proposals are found");
	});

	it("tells the agent that only words are searched", async () => {
		const { client, descriptions } = await mcpClient(services);
		assert.match(client.getInstructions() ?? "", /searches by words only/);
		for (const name of ["search_context", "search_nodes", "search_relations", "search_proposals"]) {
			assert.match(descriptions.get(name) ?? "", /by words/, name);
			assert.doesNotMatch(descriptions.get(name) ?? "", /by meaning|merges both/, name);
		}
		const prompt = await client.callTool({ name: "get_ingest_prompt", arguments: { text: "AccountHelper returns codes." } });
		const { note, closestDistance } = JSON.parse((prompt.content as { text: string }[])[0]!.text).retrievalQuality;
		assert.equal(closestDistance, null);
		assert.match(note, /over the whole text, by words\. Entities/);
		await client.close();
	});
});

describe("search.bm25 false: meaning only", async () => {
	const services = await createTestServices({ search: { bm25: false } });
	after(() => services.cleanUp());
	beforeEach(() => ingestBoth(services));

	it("neither the graph store nor the app data store is searched by words", async () => {
		const refuse = async (): Promise<never> => {
			throw new Error("searched by words");
		};
		const original = services.graphStore.textSearchNodes;
		services.graphStore.textSearchNodes = refuse;
		try {
			const retrieved = await services.ragService.retrieveContext({ query: "account helper", includeUnverifiedKnowledge: true });
			assert.deepEqual(retrieved.entryNodes.map((entry) => entry.matchedBy), [["meaning"]]);
			assert.deepEqual(retrieved.unverifiedNotes.map((note) => note.matchedBy), [["meaning"]]);
		} finally {
			services.graphStore.textSearchNodes = original;
		}
	});

	it("tells the agent that only the meaning is searched", async () => {
		const { client, descriptions } = await mcpClient(services);
		assert.match(client.getInstructions() ?? "", /searches by meaning only/);
		assert.match(descriptions.get("search_nodes") ?? "", /searches by meaning; match "text"/);
		await client.close();
	});
});

describe("the switches at startup", () => {
	it("both off: MindMesh does not start", async () => {
		await assert.rejects(createMindMesh({ search: { bm25: false, vector: false } } as MindMeshConfig), /are both false in config\.json/);
	});

	it("vector off: the vector and embedding settings are not even read", async () => {
		assert.ok(await createVectorStore({ search: { vector: false } } as MindMeshConfig) instanceof NoVectorStore);
	});

	it("both on: the tool texts name both searches", async () => {
		const services = await createTestServices();
		const { client, descriptions } = await mcpClient(services);
		assert.match(descriptions.get("search_nodes") ?? "", /searches by words \(.*\) and by meaning, and merges both; match "text"/);
		assert.match(descriptions.get("search_context") ?? "", /fit it best, by words and by meaning, expanded/);
		assert.doesNotMatch(client.getInstructions() ?? "", /only: /);
		await client.close();
		services.cleanUp();
	});
});

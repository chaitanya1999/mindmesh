// Optional store features: a store without a feature hides its MCP tool, answers 501 in the API, and the admin
// overview reports what is supported. With every feature (Neo4j + Chroma) nothing changes; mcpServer.test.js
// pins that tool list.
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createApp } from "../src/apps/api/server.ts";
import { createMcpServer } from "../src/apps/mcp/server.ts";
import { storeCapabilities } from "../src/core/capabilities.ts";
import { createTestServices, startHttp } from "./helpers/testServices.js";

const OPTIONAL_TOOLS = ["search_relations", "find_paths", "query_cypher"];

async function mcpClient(services: Awaited<ReturnType<typeof createTestServices>>) {
	const client = new Client({ name: "mindmesh-test", version: "0.0.0" });
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	await createMcpServer({ ...services, llmProvider: null }).connect(serverTransport);
	await client.connect(clientTransport);
	return client;
}

describe("storeCapabilities", () => {
	// Only its presence counts; it is never called.
	const method = async (): Promise<never> => {
		throw new Error("not called");
	};

	it("counts a feature only when the store declares it and has its methods", () => {
		const graph = { capabilities: { cypher: true, paths: true }, runReadOnlyQuery: method, findPaths: method };
		const vector = { capabilities: { relationSearch: true, vectorInspection: true }, queryRelations: method, listCollectionsWithCounts: method, queryCollections: method };
		assert.deepEqual(storeCapabilities(graph, vector), { cypher: true, paths: true, relationSearch: true, vectorInspection: true });
	});

	it("ignores a declaration without the method, and a method without a declaration", () => {
		const graph = { capabilities: { cypher: true }, findPaths: method };
		const vector = { capabilities: { vectorInspection: true }, listCollectionsWithCounts: method };
		assert.deepEqual(storeCapabilities(graph, vector), { cypher: false, paths: false, relationSearch: false, vectorInspection: false });
		assert.deepEqual(storeCapabilities(null, undefined), { cypher: false, paths: false, relationSearch: false, vectorInspection: false });
	});
});

describe("stores with every optional feature (Neo4j + Chroma)", async () => {
	const services = await createTestServices();
	after(() => services.cleanUp());

	it("report every feature", async () => {
		assert.deepEqual(services.capabilities, { cypher: true, paths: true, relationSearch: true, vectorInspection: true });
		assert.deepEqual((await services.adminService.overview()).capabilities, services.capabilities);
	});

	it("offer every optional tool and name them in the server instructions", async () => {
		const client = await mcpClient(services);
		const names = (await client.listTools()).tools.map((tool) => tool.name);
		for (const name of OPTIONAL_TOOLS) {
			assert.ok(names.includes(name), `${name} is offered`);
			assert.match(client.getInstructions() ?? "", new RegExp(`\`${name}\``));
		}
		await client.close();
	});
});

describe("stores without the optional features", async () => {
	const PASSWORD = "correct horse battery";
	const services = await createTestServices({ graphCapabilities: {}, vectorCapabilities: {}, adminPassword: PASSWORD });
	after(() => services.cleanUp());

	it("report none", async () => {
		// A collection exists, so an unguarded listing would show it. Both methods are the Chroma store's own.
		const chroma = services.vectorStore as typeof services.vectorStore & { getNodeCollection(): Promise<unknown> };
		await chroma.getNodeCollection();
		assert.ok((await chroma.listCollectionsWithCounts!()).length > 0);
		assert.deepEqual(services.capabilities, { cypher: false, paths: false, relationSearch: false, vectorInspection: false });
		const overview = await services.adminService.overview();
		assert.deepEqual(overview.capabilities, services.capabilities);
		assert.deepEqual(overview.chroma.collections, [], "no collection listing without vector inspection");
	});

	it("hide the optional MCP tools and leave them out of the instructions", async () => {
		const client = await mcpClient(services);
		const names = (await client.listTools()).tools.map((tool) => tool.name);
		const instructions = client.getInstructions() ?? "";
		for (const name of OPTIONAL_TOOLS) {
			assert.ok(!names.includes(name), `${name} is hidden`);
			assert.doesNotMatch(instructions, new RegExp(name));
		}
		assert.ok(names.includes("search_nodes") && names.includes("explore_graph"), "the other tools stay");
		assert.match(instructions, /use `search_nodes`, `get_node`, and `explore_graph` to go deeper/);
		await client.close();
	});

	it("refuse the features in the services with 501 and say what is missing", async () => {
		const refusals: Array<[string, () => Promise<unknown>, RegExp]> = [
			["cypher", () => services.graphReadService.queryCypher({ cypher: "MATCH (n) RETURN n" }), /Cypher queries are not supported/],
			["paths", () => services.graphReadService.findPaths({ from: "a", to: "b" }), /Path search is not supported/],
			["relation search", () => services.graphReadService.searchRelations({ query: "uses", limit: 10 }), /Relation search is not supported/],
			["vector match", () => services.adminService.vectorMatch({ query: "x", collections: ["c"], topK: 5 }), /Vector index inspection is not supported/],
		];
		for (const [label, call, message] of refusals) {
			await assert.rejects(call, (error: { status?: number; message: string }) => error.status === 501 && message.test(error.message), label);
		}
	});

	it("answer 501 in the admin API with the message, not a generic server error", async () => {
		const http = await startHttp(createApp(services));
		try {
			const login = await fetch(`${http.baseUrl}/api/admin/login`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ password: PASSWORD }),
			});
			assert.equal(login.status, 200);
			const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
			for (const [url, body, message] of [
				["/api/admin/query/cypher", { cypher: "MATCH (n) RETURN n" }, /Cypher queries are not supported by the configured stores/],
				["/api/admin/query/vector", { query: "x", collections: ["c"] }, /Vector index inspection is not supported/],
			] as const) {
				const response = await fetch(http.baseUrl + url, {
					method: "POST",
					headers: { "content-type": "application/json", cookie },
					body: JSON.stringify(body),
				});
				assert.equal(response.status, 501, url);
				assert.match(((await response.json()) as { error: string }).error, message);
			}
		} finally {
			await http.close();
		}
	});
});

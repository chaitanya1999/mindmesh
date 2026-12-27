// GraphSearch: the search by words (graph store) and by meaning (vector store), merged; and that Ask, ingest and the
// MCP reads all find what only one of the two can find.
import assert from "node:assert/strict";
import { after, beforeEach, describe, it } from "node:test";
import { GraphSearch } from "../src/core/search/graphSearch.ts";
import type { GraphNode, GraphRelation } from "../src/core/contracts/records.ts";
import type { IndexHit } from "../src/core/contracts/stores.ts";
import { loadGraphSchema } from "../src/core/schema/graphSchema.ts";
import { createTestServices, node, relation } from "./helpers/testServices.ts";

const hit = (id: string, distance = 0.5): IndexHit => ({ id, distance, metadata: { label: `vector ${id}` } });

function searchOver({ text = [], vector = [] }: { text?: GraphNode[]; vector?: IndexHit[] }, settings = {}) {
	const calls: Record<string, unknown[]> = {};
	const graphSearch = new GraphSearch({
		graphStore: {
			async textSearchNodes(...args) {
				calls.text = args;
				return text;
			},
			async textSearchRelations(...args) {
				calls.textRelations = args;
				return [] as GraphRelation[];
			},
		},
		vectorStore: {
			async queryNodes(...args) {
				calls.vector = args;
				return vector;
			},
			async queryRelations(...args) {
				calls.vectorRelations = args;
				return [hit("rel:1")];
			},
		},
		settings,
	});
	return { graphSearch, calls };
}

describe("GraphSearch", () => {
	it("merges both searches and says which one found each hit", async () => {
		const { graphSearch } = searchOver({ text: [node("both", "api", "Both"), node("words", "api", "Words")], vector: [hit("node:meaning", 0.2), hit("node:both", 0.3)] });

		assert.deepEqual(await graphSearch.searchNodes("anything", 5), [
			{ id: "node:both", metadata: { label: "Both", name: "both", type: "api" }, distance: 0.3, matchedBy: ["text", "meaning"] },
			{ id: "node:meaning", metadata: { label: "vector node:meaning" }, distance: 0.2, matchedBy: ["meaning"] },
			{ id: "node:words", metadata: { label: "Words", name: "words", type: "api" }, distance: null, matchedBy: ["text"] },
		]);
	});

	it("gives the words to one search and the whole text to the other, with the same filters", async () => {
		const { graphSearch, calls } = searchOver({});
		await graphSearch.searchNodes("What does AccountHelper do?", 5, { type: "apex", scope: "bu:roofing" });
		await graphSearch.searchRelations("who uses it", 30, { relation: "uses", scope: "bu:roofing" });

		assert.deepEqual(calls.text, [["accounthelper", "account", "helper"], 20, { type: "apex", scope: "bu:roofing", nameWeight: 1.5 }]);
		assert.deepEqual(calls.vector, ["What does AccountHelper do?", 20, { type: "apex", scope: "bu:roofing" }]);
		assert.deepEqual(calls.textRelations, [["uses"], 30, { relation: "uses", scope: "bu:roofing", nameWeight: 1.5 }], "a limit above search.candidates is what each search returns");
		assert.deepEqual(calls.vectorRelations, ["who uses it", 30, { relation: "uses", scope: "bu:roofing" }]);
	});

	it("uses the numbers of config.json `search`", async () => {
		const stores = { text: ["w1", "w2", "w3", "w4"].map((name) => node(name, "api")), vector: ["m1", "m2", "m3", "m4"].map((id) => hit(id)) };
		const { graphSearch, calls } = searchOver(stores, { candidates: 7, nameWeight: 9, bm25Share: 0.75 });
		const found = await graphSearch.searchNodes("x1", 4);
		assert.deepEqual(found.map((item) => item.matchedBy[0]).sort(), ["meaning", "text", "text", "text"], "three of four places");
		assert.deepEqual([(calls.text as unknown[])[1], (calls.vector as unknown[])[1]], [7, 7]);
		assert.equal((calls.text as { nameWeight: number }[])[2]?.nameWeight, 9);
	});

	it("does not ask a search that is switched off", async () => {
		const stores = { text: [node("words", "api")], vector: [hit("node:meaning")] };
		const wordsOnly = searchOver(stores, { vector: false });
		assert.deepEqual((await wordsOnly.graphSearch.searchNodes("x1", 5)).map((item) => item.id), ["node:words"]);
		await wordsOnly.graphSearch.searchRelations("x1", 5);
		assert.deepEqual(Object.keys(wordsOnly.calls).sort(), ["text", "textRelations"]);

		const meaningOnly = searchOver(stores, { bm25: false });
		assert.deepEqual((await meaningOnly.graphSearch.searchNodes("x1", 5)).map((item) => item.id), ["node:meaning"]);
		await meaningOnly.graphSearch.searchRelations("x1", 5);
		assert.deepEqual(Object.keys(meaningOnly.calls).sort(), ["vector", "vectorRelations"]);
	});

	it("fails when one of the searches fails", async () => {
		const { graphSearch } = searchOver({ text: [node("words", "api")] });
		graphSearch.vectorStore.queryNodes = async () => {
			throw new Error("chroma down");
		};
		await assert.rejects(graphSearch.searchNodes("words", 5), /chroma down/);
	});
});

describe("what only one search finds reaches Ask, ingest and the reads", async () => {
	const services = await createTestServices({ scope: { nodes: true, relations: true } });
	after(() => services.cleanUp());

	// `by_words` has no vector; `by_meaning` shares no word with the question.
	const QUESTION = "Which code does AccountHelper return?";
	beforeEach(async () => {
		services.reset();
		const byWords = node("apex_account_helper", "api", "AccountHelper", "Checks addresses.");
		const byMeaning = node("address_check", "screen", "Address Check", "Validates postal data.");
		services.graphStore.seed({ nodes: [byWords, byMeaning], relations: [relation("address_check", "uses", "apex_account_helper", "nightly")] });
		await services.vectorStore.upsertNode(byMeaning);
	});
	const both = ["node:address_check", "node:apex_account_helper"];

	it("Ask and search_context", async () => {
		const retrieved = await services.ragService.retrieveContext({ query: QUESTION, depth: 0 });
		assert.deepEqual(retrieved.entryNodes.map((entry) => entry.id).sort(), both);
		assert.match(retrieved.context, /node:apex_account_helper[\s\S]*Checks addresses/);
	});

	it("ingest, also when the name stands at the end of a long text", async () => {
		const graphSchema = loadGraphSchema({ schema: { path: services.schemaPath } });
		const text = `${Array.from({ length: 2000 }, (_, index) => `filler${index}`).join(" ")} apex_account_helper`;
		const context = await services.ingestionService.retrieveExistingContext({ text, graphSchema });
		assert.deepEqual(context.entryNodes.map((entry) => entry.id).sort(), both);
	});

	it("a node is found by another name in its description", async () => {
		services.graphStore.seed({ nodes: [node("job_request", "screen", "Job Request", "Starts a visit. Also called: intake form, walk-in sheet.")] });
		const { results } = await services.graphReadService.searchNodes({ query: "walk-in sheet" });
		assert.equal(results[0]?.id, "node:job_request");
	});

	it("search_nodes and search_relations", async () => {
		const nodes = await services.graphReadService.searchNodes({ query: QUESTION });
		assert.deepEqual(nodes.results.map((item) => item.id).sort(), both);

		const relations = await services.graphReadService.searchRelations({ query: "account helper" });
		assert.equal(relations.results.length, 1, "found by an endpoint's name; the relation has no vector");
		assert.deepEqual(relations.results[0]?.matchedBy, ["text"]);
		assert.equal(relations.results[0]?.distance, null);
	});
});

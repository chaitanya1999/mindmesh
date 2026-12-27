// Ask with chat history: what is searched, what the LLM sees, and that Ask and retrieveContext() (MCP
// search_context) share one retrieval.
import assert from "node:assert/strict";
import { after, beforeEach, describe, it } from "node:test";
import { HybridRagService } from "../src/core/rag/hybridRagService.ts";
import type { GraphSearch } from "../src/core/search/graphSearch.ts";
import type { ProposalStorage } from "../src/core/proposals/proposalStorage.ts";
import { createTestServices, records } from "./helpers/testServices.ts";

const QUESTION = "And which errors can it return?";
// Four turns: more than the six messages the search uses.
const HISTORY = [1, 2, 3, 4].flatMap((turn) => [
	{ role: "user", content: `Question ${turn}?` },
	{ role: "assistant", content: `Answer ${turn}.` },
]);

describe("Ask with chat history", async () => {
	const services = await createTestServices();
	after(() => services.cleanUp());

	const searched: { nodes: string[]; proposals: string[] } = { nodes: [], proposals: [] };
	const graphSearch: GraphSearch = Object.assign(Object.create(services.graphSearch), {
		searchNodes(...args: Parameters<GraphSearch["searchNodes"]>) {
			searched.nodes.push(args[0]);
			return services.graphSearch.searchNodes(...args);
		},
	});
	const proposals: ProposalStorage = Object.assign(Object.create(services.ragService.proposals), {
		search(...args: Parameters<ProposalStorage["search"]>) {
			searched.proposals.push(args[0]);
			return services.ragService.proposals.search(...args);
		},
	});
	const ragWith = (options: { memoryEnabled: boolean; memoryMaxMessages?: number }) =>
		new HybridRagService({ ...services.ragService, graphSearch, proposals, ...options });

	beforeEach(async () => {
		services.reset();
		searched.nodes = [];
		searched.proposals = [];
		services.ingestionService.ingestion.mode = "auto";
		services.llmProvider.nextResponse = records("NODE_CREATE|permit_api|Permit API|api|Checks permits.|");
		await services.hitlService.ingestText({ text: "The permit API checks permits.", source: "test", userName: "tester" });
		services.ingestionService.ingestion.mode = "hitl";
		services.llmProvider.nextResponse = records("NODE_CREATE|permit_error|Permit error|screen|Returned by the permit API.|");
		await services.hitlService.ingestText({ text: "The permit API returns errors.", source: "test", userName: "tester" });
		services.llmProvider.nextResponse = "The answer.";
		services.llmProvider.requests.length = 0;
	});

	it("searches with the question alone when there is no history", async () => {
		await ragWith({ memoryEnabled: true }).answer({ query: QUESTION });

		assert.deepEqual(searched.nodes, [QUESTION]);
		assert.deepEqual(searched.proposals, []);
		assert.doesNotMatch(services.llmProvider.requests[0].prompt ?? "", /Current chat session context:/);
	});

	it("searches with the last six messages and the question, without labels; the LLM sees every message", async () => {
		const result = await ragWith({ memoryEnabled: true }).answer({ query: QUESTION, memoryMessages: HISTORY, includeUnverifiedKnowledge: true });

		const recent = [2, 3, 4].map((turn) => `User: Question ${turn}?\nAssistant: Answer ${turn}.`).join("\n");
		const searchText = `${[2, 3, 4].map((turn) => `Question ${turn}?\nAnswer ${turn}.`).join("\n")}\n${QUESTION}`;
		assert.deepEqual(searched, { nodes: [searchText], proposals: [searchText] });

		const prompt = services.llmProvider.requests[0].prompt ?? "";
		assert.ok(prompt.includes(`Current chat session context:\nUser: Question 1?\nAssistant: Answer 1.\n${recent}\n\nCurrent question: ${QUESTION}`));
		assert.ok(prompt.startsWith(`Verified graph context:\n${result.context}`));
		assert.match(prompt, /Unverified note 1:[\s\S]*permit_error/);
		assert.equal(result.answer, "The answer.");
		assert.deepEqual(result.graph.nodes.map((node) => node.id), ["node:permit_api"]);
	});

	it("keeps at most memoryMaxMessages messages, and none when memory is off", async () => {
		await ragWith({ memoryEnabled: true, memoryMaxMessages: 2 }).answer({ query: QUESTION, memoryMessages: HISTORY });
		const prompt = services.llmProvider.requests[0].prompt ?? "";
		assert.match(prompt, /context:\nUser: Question 4\?\nAssistant: Answer 4\.\n\n/);

		await ragWith({ memoryEnabled: false }).answer({ query: QUESTION, memoryMessages: HISTORY });
		assert.equal(searched.nodes.at(-1), QUESTION);
		assert.doesNotMatch(services.llmProvider.requests[1].prompt ?? "", /Current chat session context:/);
	});

	it("Ask and retrieveContext() retrieve the same", async () => {
		const rag = ragWith({ memoryEnabled: true });
		const answered = await rag.answer({ query: QUESTION, memoryMessages: HISTORY, includeUnverifiedKnowledge: true });
		const retrieved = await rag.retrieveContext({ query: QUESTION, memoryMessages: HISTORY, includeUnverifiedKnowledge: true });

		assert.equal(searched.nodes[0], searched.nodes[1]);
		assert.equal(searched.proposals[0], searched.proposals[1]);
		for (const key of ["entryNodes", "graph", "context", "depth", "scope"] as const) {
			assert.deepEqual(answered[key], retrieved[key], key);
		}
		assert.ok((services.llmProvider.requests[0].prompt ?? "").includes(retrieved.unverifiedContext));
	});
});

// IngestionService over fake stores: the extraction prompt, graph and pending-proposal context, HITL-mode
// proposals, reconciling with pending proposals, and the debug log on failure.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import type { TextRequest } from "../src/core/contracts/providers.ts";
import type { GraphSlice } from "../src/core/contracts/records.ts";
import type { Prompts } from "../src/core/prompts/promptRegistry.ts";
import { buildExtractionPrompt } from "../src/core/prompts/promptRegistry.ts";
import { formatExtractionGraphContext } from "../src/core/rag/graphContext.ts";
import { PARSER_SCHEMA, asTextLlm, createServicePrompts, hitlFor, ingestionWith, memoryProposals, pendingOf, storedFrom } from "./helpers/fakeServices.ts";
import type { ProposalStorage } from "../src/core/proposals/proposalStorage.ts";

const PENDING_ID = "hitl:pending_sales_journey";

// Proposals holding one pending proposal that creates sales_journey_flow; the proposal index finds it for every
// query and records the last query in `queries`.
async function proposalsWithPendingSalesJourney(type: string): Promise<{ proposals: ProposalStorage; queries: { query: string; topK: number }[] }> {
	const queries: { query: string; topK: number }[] = [];
	const proposals = memoryProposals({
		async queryProposalIndex(query, topK) {
			queries.push({ query, topK });
			return [{ id: PENDING_ID, distance: 0.1 }];
		},
	});
	await proposals.create({
		id: PENDING_ID,
		status: "pending",
		userName: "Frontend User",
		userInput: "",
		createdAt: "2026-01-01T00:00:00.000Z",
		llmResponse: ["<start#$#$>", `NODE_CREATE|sales_journey_flow|Sales Journey Flow|${type}|||`, "</end#$#$>"].join("\n"),
	});
	return { proposals, queries };
}

let prompts: Prompts;
let cleanUp: () => Promise<void>;
before(async () => {
	({ prompts, cleanUp } = await createServicePrompts());
});
after(() => cleanUp());

describe("extraction prompt", () => {
	it("renders the schema, the graph context and the user input", () => {
		const renderedPrompt = buildExtractionPrompt("Schema:\n{{GRAPH_SCHEMA}}\nContext:\n{{EXISTING_GRAPH_CONTEXT}}\nInput:\n{{USER_INPUT}}", {
			graphSchema: PARSER_SCHEMA,
			existingGraphContext: "node:existing_bob | label: Bob",
			userInput: "there is one more Bob",
		});
		assert.ok(renderedPrompt.includes("Approved node types:"), "Extraction prompt did not render schema.");
		assert.ok(renderedPrompt.includes("node:existing_bob"), "Extraction prompt did not render existing graph context.");
		assert.ok(renderedPrompt.includes("there is one more Bob"), "Extraction prompt did not render user input.");
	});

	it("renders graph context as readable relation sentences without relation ids", () => {
		const extractionContext = formatExtractionGraphContext({
			nodes: [
				{ id: "node:bob", label: "Bob", name: "bob", type: "person", description: "", scope: [] },
				{ id: "node:alice", label: "Alice", name: "alice", type: "person", description: "", scope: [] },
			],
			relations: [
				{
					id: "rel:manages",
					sourceId: "node:bob",
					targetId: "node:alice",
					relation: "manages",
					information: "for the ABC project",
					description: "",
					scope: [],
				},
			],
		});
		assert.ok(extractionContext.includes("[node:bob] Bob manages [node:alice] Alice."), "Extraction graph context should render readable relation sentences.");
		assert.ok(extractionContext.includes("Extra: for the ABC project."), "Extraction graph context should preserve extra relation information.");
		assert.ok(!extractionContext.includes("[rel:manages]"), "Extraction graph context should not include relation IDs.");
	});
});

describe("ingestion context", () => {
	it("retrieves graph context with the ingestion settings and indexes what was stored", async () => {
		let capturedVectorQuery = null as { query: string; topK: number } | null;
		let capturedGraphExpansion = null as { nodeIds: string[]; depth: number } | null;
		let capturedExtractionRequest = null as TextRequest | null;
		let indexedGraph = null as GraphSlice | null;
		const service = ingestionWith({
			llmProvider: asTextLlm({
				async extractGraph(request) {
					capturedExtractionRequest = request;
					return {
						nodes: [
							{ name: "bob_2", label: "Bob", type: "person", description: "Another person named Bob." },
						],
						relations: [],
						schemaSuggestions: { nodeTypes: [], relationshipTypes: [] },
					};
				},
			}),
			graphStore: {
				async getExistingNodeIds() {
					return [];
				},
				async expandFromNodes(nodeIds, depth) {
					capturedGraphExpansion = { nodeIds, depth };
					return {
						nodes: [
							{ id: "node:bob", label: "Bob", name: "bob", type: "person", description: "Existing Bob.", scope: [], distance: 0 },
						],
						relations: [],
						truncated: false,
					};
				},
				async applyGraph(graph) {
					return storedFrom(graph);
				},
			},
			vectorStore: {
				async queryNodes(query, topK) {
					capturedVectorQuery = { query, topK };
					return [{ id: "node:bob", metadata: { label: "Bob" }, distance: 0.1 }];
				},
				async upsertGraphIndex(graph) {
					indexedGraph = graph;
				},
			},
			prompts,
			ingestion: {
				contextEnabled: true,
				contextTopK: 2,
				contextDepth: 1,
			},
		});
		await hitlFor(service).ingestText({ text: "There is one more Bob.", source: "test" });
		assert.equal(capturedVectorQuery?.query, "There is one more Bob.", "Ingestion service did not query vector context with input text.");
		assert.equal(capturedVectorQuery?.topK, 2, "Ingestion service did not use ingestion context topK.");
		assert.equal(capturedGraphExpansion?.depth, 1, "Ingestion service did not use ingestion context depth.");
		assert.ok(capturedExtractionRequest?.systemPrompt.includes("node:bob"), "Ingestion extraction prompt did not include retrieved graph context.");
		assert.ok(capturedExtractionRequest?.systemPrompt.includes("There is one more Bob."), "Ingestion extraction prompt did not include user input.");
		assert.equal(capturedExtractionRequest?.prompt, "", "Ingestion extraction should render dynamic values into the extraction template.");
		assert.equal(indexedGraph?.nodes?.[0]?.id, "node:bob_2", "Ingestion service did not index normalized stored graph.");
	});

	it("includes pending proposals as context with their node ids", async () => {
		let pendingContextExtractionRequest = null as TextRequest | null;
		const { proposals, queries } = await proposalsWithPendingSalesJourney("flow");
		const pendingContextService = ingestionWith({
			proposals,
			llmProvider: asTextLlm({
				async extractGraph(request) {
					pendingContextExtractionRequest = request;
					return {
						nodes: [],
						relations: [],
						schemaSuggestions: { nodeTypes: [], relationshipTypes: [] },
					};
				},
			}),
			graphStore: {
				async getExistingNodeIds() {
					return [];
				},
				async expandFromNodes() {
					return { nodes: [], relations: [], truncated: false };
				},
				async applyGraph(graph) {
					return storedFrom(graph);
				},
			},
			vectorStore: {
				async queryNodes() {
					return [];
				},
				async upsertGraphIndex() {},
			},
			prompts,
			ingestion: {
				contextEnabled: true,
				contextTopK: 2,
				contextDepth: 1,
			},
		});
		await hitlFor(pendingContextService).ingestText({ text: "Sales Journey Flow contains apple stage", source: "test" });
		assert.equal(queries[0]?.query, "Sales Journey Flow contains apple stage", "Pending HITL context should query with input text.");
		assert.equal(queries[0]?.topK, 2 * 4, "Pending HITL context should reuse ingestion context topK (the index is asked for four times as many, to skip stale entries).");
		assert.ok(pendingContextExtractionRequest?.systemPrompt.includes("Pending HITL context"), "Ingestion prompt should include pending HITL context.");
		assert.ok(pendingContextExtractionRequest?.systemPrompt.includes("[node:sales_journey_flow] Sales Journey Flow"), "Pending HITL context should expose pending node IDs for reuse.");
	});
});

describe("HITL mode", () => {
	it("stores the raw response as a proposal and leaves the graph alone", async () => {
		const proposals = memoryProposals();
		let hitlGraphTouched = false;
		const hitlService = ingestionWith({
			proposals,
			llmProvider: asTextLlm({
				async extractGraphWithRawResponse() {
					return {
						rawResponse: "<start#$#$>\nNODE_CREATE|draft_screen|Draft Screen|screen||\n<end#$#$>",
						graph: {
							nodes: [{ name: "draft_screen", label: "Draft Screen", type: "screen", description: "" }],
							relations: [],
							schemaSuggestions: { nodeTypes: [], relationshipTypes: [] },
						},
					};
				},
			}),
			graphStore: {
				async getExistingNodeIds() {
					return [];
				},
				async expandFromNodes() {
					return { nodes: [], relations: [], truncated: false };
				},
				async applyGraph() {
					hitlGraphTouched = true;
					return storedFrom({ nodes: [], relations: [] });
				},
			},
			vectorStore: {
				async queryNodes() {
					return [];
				},
			},
			prompts,
			ingestion: {
				mode: "hitl",
				hitlDefaultUserName: "reviewer",
				contextEnabled: true,
				contextTopK: 1,
				contextDepth: 1,
			},
		});
		const hitlResult = pendingOf(await hitlFor(hitlService).ingestText({ text: "Draft screen exists.", source: "test", userName: "Frontend User" }));
		assert.equal(hitlResult.status, "pending_hitl", "HITL ingestion should return a pending status.");
		const hitlStoredNote = await proposals.get(hitlResult.hitlNote.id);
		assert.equal(hitlStoredNote?.userName, "Frontend User", "HITL ingestion should store the request user name.");
		assert.equal(hitlStoredNote?.userInput, "Draft screen exists.", "HITL ingestion should store the human input.");
		assert.ok(hitlStoredNote?.llmResponse.includes("NODE_CREATE|draft_screen"), "HITL ingestion should store the raw LLM response.");
		assert.equal(hitlGraphTouched, false, "HITL ingestion should not apply graph mutations immediately.");
	});

	it("rewrites a create of a node another pending proposal creates as an update", async () => {
		const { proposals } = await proposalsWithPendingSalesJourney("screen");
		const duplicatePendingHitlService = ingestionWith({
			proposals,
			llmProvider: asTextLlm({
				async extractGraphWithRawResponse() {
					return {
						rawResponse: [
							"<start#$#$>",
							"NODE_CREATE|sales_journey_flow|Sales Journey Flow|screen|Duplicate create emitted by model.||",
							"NODE_CREATE|apple_stage|Apple Stage|screen|||",
							"RELATION_CREATE|sales_journey_flow|apple_stage|contains||||",
							"</end#$#$>",
						].join("\n"),
						graph: {
							nodes: [
								{ name: "sales_journey_flow", label: "Sales Journey Flow", type: "screen", description: "Duplicate create emitted by model.", operation: "create" },
								{ name: "apple_stage", label: "Apple Stage", type: "screen", description: "", operation: "create" },
							],
							relations: [
								{ sourceName: "sales_journey_flow", targetName: "apple_stage", relation: "contains", operation: "create" },
							],
							schemaSuggestions: { nodeTypes: [], relationshipTypes: [] },
						},
					};
				},
			}),
			graphStore: {
				async getExistingNodeIds() {
					return [];
				},
				async expandFromNodes() {
					return { nodes: [], relations: [], truncated: false };
				},
				async applyGraph() {
					throw new Error("HITL duplicate guard test should not touch graph DB.");
				},
			},
			vectorStore: {
				async queryNodes() {
					return [];
				},
			},
			prompts,
			ingestion: {
				mode: "hitl",
				contextEnabled: true,
				contextTopK: 2,
				contextDepth: 1,
			},
		});
		const duplicateResult = pendingOf(await hitlFor(duplicatePendingHitlService).ingestText({ text: "Sales Journey Flow contains apple stage", source: "test", userName: "Frontend User" }));
		const duplicatePendingHitlStoredNote = await proposals.get(duplicateResult.hitlNote.id);
		assert.ok(duplicatePendingHitlStoredNote?.llmResponse.includes("NODE_UPDATE|sales_journey_flow"), "Pending duplicate node creates should be rewritten as updates.");
		assert.ok(!duplicatePendingHitlStoredNote?.llmResponse.includes("NODE_CREATE|sales_journey_flow"), "Pending duplicate node creates should not remain in stored HITL response.");
		assert.ok(duplicatePendingHitlStoredNote?.llmResponse.includes("NODE_CREATE|apple_stage"), "New nodes should remain creates after pending duplicate reconciliation.");
	});
});

describe("debug log", () => {
	it("writes the error details when an ingest fails", async () => {
		const failingLogDir = await fs.mkdtemp(path.join(os.tmpdir(), "kg-ingest-debug-"));
		try {
			const failingService = ingestionWith({
				llmProvider: asTextLlm({
					async extractGraph() {
						return {
							nodes: [{ name: "bob", label: "Bob", type: "person", description: "" }],
							relations: [],
						};
					},
				}),
				graphStore: {
					async getExistingNodeIds() {
						return [];
					},
					async expandFromNodes() {
						return { nodes: [], relations: [], truncated: false };
					},
					async applyGraph(graph) {
						return storedFrom(graph);
					},
				},
				vectorStore: {
					async queryNodes() {
						return [];
					},
					async upsertGraphIndex() {
						throw new Error("vector failure");
					},
				},
				prompts,
				logging: {
					enabled: true,
					directory: failingLogDir,
					scopes: ["ingest"],
				},
				ingestion: {
					contextEnabled: true,
					contextTopK: 1,
					contextDepth: 1,
				},
			});
			await assert.rejects(hitlFor(failingService).ingestText({ text: "Bob exists.", source: "test" }));
			const [logFile] = await fs.readdir(failingLogDir);
			const logText = await fs.readFile(path.join(failingLogDir, logFile), "utf8");
			assert.ok(logText.includes("## Ingestion Error") && logText.includes("vector failure"), "Ingestion service should write debug log details when ingest fails.");
		} finally {
			await fs.rm(failingLogDir, { recursive: true, force: true });
		}
	});
});

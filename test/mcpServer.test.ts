// Characterization tests for the MCP tools, over the SDK's in-memory transport.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../src/apps/mcp/server.ts";
import type { GraphNode, GraphRelation } from "../src/core/contracts/records.ts";
import type { ReadOnlyQueryOptions } from "../src/core/contracts/stores.ts";
import { createTestServices, node, records, relation, toolText } from "./helpers/testServices.ts";
import type { TestServices } from "./helpers/testServices.ts";

// Shapes of the parsed tool results the assertions read.
type Item = { id: string; [key: string]: unknown };
type Named = { name: string; [key: string]: unknown };

const services = await createTestServices({ mode: "auto" });
const client = new Client({ name: "mindmesh-test", version: "0.0.0" });

async function connectClient(serverServices: TestServices): Promise<Client> {
	const connected = new Client({ name: "mindmesh-test", version: "0.0.0" });
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	await createMcpServer({ ...serverServices, llmProvider: null }).connect(serverTransport);
	await connected.connect(clientTransport);
	return connected;
}

before(async () => {
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	await createMcpServer({ ...services, llmProvider: null }).connect(serverTransport);
	await client.connect(clientTransport);
});
after(async () => {
	await client.close();
	services.cleanUp();
});
beforeEach(() => services.reset());

const READ_TOOLS = [
	"search_context", "search_nodes", "search_relations", "get_node", "explore_graph", "find_paths", "query_cypher",
	"get_schema", "search_proposals", "list_proposals", "get_proposal", "get_ingest_prompt", "get_regenerate_prompt", "get_job_prompt",
];
const PROPOSE_TOOLS = ["submit_ingest", "submit_regeneration", "save_reviewer_notes"];
const DECISION_TOOLS = ["approve_proposal", "reject_proposal"];

// Tool results are JSON text; the assertions check their shape, so the parsed result is left untyped.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function callTool(name: string, args: Record<string, unknown>, onClient = client): Promise<any> {
	const result = await onClient.callTool({ name, arguments: args });
	assert.notEqual(result.isError, true, toolText(result));
	return JSON.parse(toolText(result));
}

async function callToolError(name: string, args: Record<string, unknown>, onClient = client): Promise<string> {
	const result = await onClient.callTool({ name, arguments: args });
	assert.equal(result.isError, true, `expected ${name} to fail`);
	return toolText(result);
}

// Seeds approved nodes and relations in the graph and indexes their vectors, as an approval would.
async function seedGraph({ nodes = [], relations = [] }: { nodes?: GraphNode[]; relations?: GraphRelation[] }) {
	services.graphStore.seed({ nodes, relations });
	await services.vectorStore.upsertGraphIndex({ nodes, relations });
}

// Stores a proposal through submit_ingest in hitl mode and returns its tool result.
async function propose(...lines: string[]) {
	services.ingestionService.ingestion.mode = "hitl";
	return callTool("submit_ingest", { scope: "", records: records(...lines), text: `input: ${lines[0]}`, author: "author" });
}

describe("MCP tools", () => {
	it("lists the tools with hints; review decisions are off by default", async () => {
		const { tools } = await client.listTools();
		assert.deepEqual(tools.map((tool) => tool.name).sort(), [...READ_TOOLS, ...PROPOSE_TOOLS].sort());
		for (const name of READ_TOOLS) {
			assert.equal(tools.find((tool) => tool.name === name)?.annotations?.readOnlyHint, true, `${name} should be read-only`);
		}
		for (const name of PROPOSE_TOOLS) {
			assert.equal(tools.find((tool) => tool.name === name)?.annotations?.readOnlyHint, false, `${name} writes`);
		}
		assert.equal(tools.find((tool) => tool.name === "submit_regeneration")?.annotations?.destructiveHint, true);
	});

	it("get_ingest_prompt returns the prompt, retrieved nodes, pending nodes, and a retrieval quality note", async () => {
		await seedGraph({ nodes: [node("booking_screen", "screen", "Booking Screen")] });
		await propose("NODE_CREATE|permit_api|Permit API|api|||");
		services.ingestionService.ingestion.mode = "auto";

		const result = await callTool("get_ingest_prompt", { scope: "", text: "Booking screen calls the permit API." });

		assert.match(result.extractionSystemPrompt, /Booking screen calls the permit API\./);
		assert.match(result.extractionSystemPrompt, /node:booking_screen/);
		assert.deepEqual(result.retrievedNodes, [{ id: "node:booking_screen", label: "Booking Screen", type: "screen", scope: [] }]);
		assert.equal(result.pendingNodes[0].id, "node:permit_api");
		assert.equal(result.pendingNodes[0].verified, false);
		assert.equal(result.retrievalQuality.entryNodeCount, 1);
		assert.match(result.retrievalQuality.note, /look up every entity/);
		assert.match(result.instructions, /submit_ingest/);
		assert.equal(result.ingestionMode, "auto");
	});

	it("get_ingest_prompt tells the agent to look everything up when nothing was retrieved", async () => {
		const result = await callTool("get_ingest_prompt", { scope: "", text: "Brand new things." });

		assert.equal(result.retrievalQuality.entryNodeCount, 0);
		assert.match(result.retrievalQuality.note, /retrieved no existing nodes/);
	});

	it("submit_ingest applies clean creates in auto mode", async () => {
		const result = await callTool("submit_ingest", {
			records: records("NODE_CREATE|a_screen|A|screen|||", "NODE_CREATE|b_api|B|api|||", "RELATION_CREATE|a_screen|b_api|uses||||"),
			text: "A uses B.",
			scope: "",
			author: "Asha",
		});

		assert.equal(result.status, "applied");
		assert.equal(result.applied, true);
		assert.deepEqual(result.nodeIds.sort(), ["node:a_screen", "node:b_api"]);
		assert.equal(result.counts.relations, 1);
		assert.equal(services.graphStore.nodes.size, 2);
		assert.equal(services.vectorStore.ids("test_relations").length, 1);
	});

	it("submit_ingest stores a proposal for a delete and returns the reasons", async () => {
		services.graphStore.seed({ nodes: [node("a_screen", "screen")] });

		const result = await callTool("submit_ingest", { scope: "", records: records("NODE_DELETE|a_screen|"), text: "Remove A.", author: "Asha" });

		assert.equal(result.status, "pending_hitl");
		assert.match(result.ref, /^#[0-9a-f]{6}$/);
		assert.match(result.id, /^hitl:/);
		assert.ok(result.reviewReasons.some((reason: string) => reason.includes("node delete")));
		assert.ok(await services.graphStore.getNode("node:a_screen"));
	});

	it("submit_ingest reconciles with pending proposals like web ingest", async () => {
		await propose("NODE_CREATE|sales_flow|Sales Flow|screen|||");

		const second = await propose("NODE_CREATE|sales_flow|Sales Flow|screen|More detail.||");

		const note = await services.hitlService.getProposal(second.id);
		assert.match(note.llmResponse, /NODE_UPDATE\|sales_flow/, "a create for a node that is already pending becomes an update");
	});

	it("regenerates a proposal by short ref: prompt with the notes, then the overwrite", async () => {
		const stored = await propose("NODE_CREATE|a_screen|A|screen|||");

		const prompt = await callTool("get_regenerate_prompt", { ref: stored.ref, notes: "A is an API." });

		assert.equal(prompt.id, stored.id);
		assert.equal(prompt.ref, stored.ref);
		assert.equal(prompt.notesSource, "chat");
		assert.match(prompt.extractionSystemPrompt, /A is an API\./);
		assert.match(prompt.previousProposal, /NODE_CREATE\|a_screen/);
		assert.match(prompt.instructions, /submit_regeneration/);

		const regenerated = await callTool("submit_regeneration", { ref: stored.ref, records: records("NODE_CREATE|a_api|A|api|||"), notes: "A is an API.", author: "Ravi" });

		assert.equal(regenerated.status, "pending_hitl");
		assert.equal(regenerated.regeneratedBy, "Ravi");
		assert.equal(regenerated.counts.nodes, 1);
		const note = await services.hitlService.getProposal(stored.id);
		assert.match(note.llmResponse, /NODE_CREATE\|a_api/);
		assert.equal(note.reviewerNotes, "A is an API.");
		assert.equal(note.regenerationOrigin, "agent");
	});

	it("get_regenerate_prompt uses saved notes, and requires notes when none are saved", async () => {
		const stored = await propose("NODE_CREATE|a_screen|A|screen|||");

		assert.match(await callToolError("get_regenerate_prompt", { ref: stored.ref }), /has no saved reviewer notes/);

		const saved = await callTool("save_reviewer_notes", { ref: stored.ref, notes: "Use the api type." });
		assert.equal(saved.reviewerNotes, "Use the api type.");
		const prompt = await callTool("get_regenerate_prompt", { ref: stored.ref });
		assert.equal(prompt.notesSource, "saved");
		assert.equal(prompt.reviewerNotes, "Use the api type.");
	});

	it("submit_regeneration leaves the proposal unchanged when the records are empty", async () => {
		const stored = await propose("NODE_CREATE|a_screen|A|screen|||");

		assert.match(await callToolError("submit_regeneration", { ref: stored.ref, records: "nothing", notes: "x", author: "Ravi" }), /no graph records/);
		assert.match((await services.hitlService.getProposal(stored.id)).llmResponse, /NODE_CREATE\|a_screen/);
	});
});

describe("The name on a proposal (config.mcp.userName)", () => {
	const SUBMIT_TOOLS = ["submit_ingest", "submit_regeneration"];
	const submission = { scope: "", records: records("NODE_CREATE|a_screen|A|screen|||"), text: "A is a screen." };
	const inputOf = async (onClient: Client, name: string) => (await onClient.listTools()).tools.find((tool) => tool.name === name)!.inputSchema;

	it("is asked for: required by both submit tools, and named in the instructions", async () => {
		for (const name of SUBMIT_TOOLS) {
			assert.ok((await inputOf(client, name)).required?.includes("author"), name);
		}
		assert.match(client.getInstructions() ?? "", /Ask the user for it once per chat/);
		assert.match((await callTool("get_ingest_prompt", { text: "A is a screen.", scope: "" })).instructions, /ask them if they have not given it/);
	});

	it("without a real name nothing is stored or applied, and the agent is told to ask the user", async () => {
		for (const mode of ["hitl", "auto"] as const) {
			services.ingestionService.ingestion.mode = mode;
			for (const author of [undefined, "", "  ", "mcp-agent", "User"]) {
				assert.match(await callToolError("submit_ingest", { ...submission, author }), /Ask the user what name to use/, `${mode}: ${author}`);
			}
		}
		assert.equal((await callTool("list_proposals", {})).total, 0);
		assert.equal(services.graphStore.nodes.size, 0);
	});

	it("a regeneration without a name leaves the proposal unchanged", async () => {
		const stored = await propose("NODE_CREATE|a_screen|A|screen|||");
		assert.match(await callToolError("submit_regeneration", { ref: stored.ref, records: records("NODE_CREATE|a_api|A|api|||"), notes: "x" }), /Ask the user what name to use/);
		assert.match((await services.hitlService.getProposal(stored.id)).llmResponse, /NODE_CREATE\|a_screen/);
	});

	it("is stored as given, without spaces around it", async () => {
		services.ingestionService.ingestion.mode = "hitl";
		await callTool("submit_ingest", { ...submission, author: " Asha " });
		assert.deepEqual((await callTool("list_proposals", {})).results.map((item: { author: string }) => item.author), ["Asha"]);
	});

	it("comes from the config when set: the tools do not ask, and an agent cannot replace it", async () => {
		const named = await connectClient({ ...services, config: { ...services.config, mcp: { userName: " Asha " } } });
		try {
			for (const name of SUBMIT_TOOLS) {
				assert.ok(!("author" in ((await inputOf(named, name)).properties ?? {})), name);
			}
			assert.doesNotMatch(named.getInstructions() ?? "", /Ask the user for it once per chat/);
			assert.doesNotMatch((await callTool("get_ingest_prompt", { text: "A is a screen.", scope: "" }, named)).instructions, /author/);

			services.ingestionService.ingestion.mode = "hitl";
			const stored = await callTool("submit_ingest", submission, named);
			assert.equal((await services.hitlService.getProposal(stored.id)).userName, "Asha");
			const other = await callTool("submit_ingest", { ...submission, records: records("NODE_CREATE|b_screen|B|screen|||"), author: "Ravi" }, named);
			assert.equal((await services.hitlService.getProposal(other.id)).userName, "Asha");
			const regenerated = await callTool("submit_regeneration", { ref: stored.ref, records: records("NODE_CREATE|a_api|A|api|||"), notes: "x" }, named);
			assert.equal(regenerated.regeneratedBy, "Asha");
		} finally {
			await named.close();
		}
	});
});

describe("MCP review decisions (config.mcp.allowReviewDecisions)", () => {
	let decisionClient: Client;
	before(async () => {
		decisionClient = await connectClient({ ...services, config: { ...services.config, mcp: { allowReviewDecisions: true } } });
	});
	after(async () => {
		await decisionClient.close();
	});

	it("registers approve_proposal and reject_proposal as destructive when enabled", async () => {
		const { tools } = await decisionClient.listTools();
		for (const name of DECISION_TOOLS) {
			assert.equal(tools.find((tool) => tool.name === name)?.annotations?.destructiveHint, true, `${name} should be registered and destructive`);
		}
	});

	it("approve_proposal applies the proposal and removes it", async () => {
		const stored = await propose("NODE_CREATE|a_screen|A Screen|screen|||");

		const result = await callTool("approve_proposal", { ref: stored.ref, reviewer: "owner" }, decisionClient);

		assert.equal(result.status, "approved");
		assert.deepEqual(result.nodeIds, ["node:a_screen"]);
		assert.ok(await services.graphStore.getNode("node:a_screen"));
		assert.equal((await services.hitlService.listProposals({ limit: 10 })).total, 0);
	});

	it("approve_proposal can approve edited records", async () => {
		const stored = await propose("NODE_CREATE|a_screen|A Screen|screen|||");

		await callTool("approve_proposal", { ref: stored.ref, reviewer: "owner", records: records("NODE_CREATE|edited_screen|Edited|screen|||") }, decisionClient);

		assert.ok(await services.graphStore.getNode("node:edited_screen"));
		assert.equal(await services.graphStore.getNode("node:a_screen"), null);
	});

	it("approve_proposal refuses a proposal that breaks the schema, keeping it pending", async () => {
		const stored = await propose("NODE_CREATE|w|Widget|gadget|||");

		assert.match(await callToolError("approve_proposal", { ref: stored.ref, reviewer: "owner" }, decisionClient), /Schema validation failed/);
		assert.equal((await services.hitlService.listProposals({ limit: 10 })).total, 1);
	});

	it("reject_proposal deletes the proposal without touching the graph, and needs a reason", async () => {
		const stored = await propose("NODE_CREATE|a_screen|A|screen|||");

		const missingReason = await decisionClient.callTool({ name: "reject_proposal", arguments: { ref: stored.ref, reviewer: "owner", reason: "" } });
		assert.equal(missingReason.isError, true);

		const result = await callTool("reject_proposal", { ref: stored.ref, reviewer: "owner", reason: "Duplicate of an existing screen." }, decisionClient);
		assert.equal(result.status, "rejected");
		assert.equal((await services.hitlService.listProposals({ limit: 10 })).total, 0);
		assert.equal(services.graphStore.nodes.size, 0);
	});

	it("the default server cannot approve or reject", async () => {
		const stored = await propose("NODE_CREATE|a_screen|A|screen|||");

		const result = await client.callTool({ name: "approve_proposal", arguments: { ref: stored.ref, reviewer: "owner" } });

		assert.equal(result.isError, true);
		assert.equal((await services.hitlService.listProposals({ limit: 10 })).total, 1);
	});
});

// The fake Chroma ignores the query text and returns matching records in insertion order, so these tests
// check filters, shapes, and that records come from the graph store, not ranking quality.
describe("MCP read tools", () => {
	it("search_context returns MindMesh's context, entry nodes, and optional pending knowledge", async () => {
		await seedGraph({
			nodes: [node("a_screen", "screen", "A Screen"), node("b_api", "api", "B API")],
			relations: [relation("a_screen", "uses", "b_api")],
		});
		await propose("NODE_CREATE|c_screen|C Screen|screen|||");

		const plain = await callTool("search_context", { query: "A screen" });
		assert.match(plain.context, /node:a_screen/);
		assert.ok(plain.entryNodes.some((entry: Item) => entry.id === "node:a_screen" && entry.type === "screen"));
		assert.equal(plain.pending, undefined);

		const withPending = await callTool("search_context", { query: "A screen", includePending: true, depth: 0 });
		assert.equal(withPending.depth, 0);
		assert.equal(withPending.pending.verified, false);
		assert.equal(withPending.pending.proposals.length, 1);
		assert.match(withPending.pending.proposals[0].ref, /^#/);
	});

	it("search_nodes returns graph records, says which search found them, filters by type, and skips stale vectors", async () => {
		await seedGraph({ nodes: [node("a_screen", "screen", "A Screen", "From Neo4j."), node("b_api", "api", "B API")] });
		await services.vectorStore.upsertNode({ ...node("ghost_screen", "screen", "Ghost"), description: "" });

		const all = await callTool("search_nodes", { query: "anything" });
		assert.equal(all.match, "hybrid");
		assert.deepEqual(all.results.map((item: Item) => item.id).sort(), ["node:a_screen", "node:b_api"]);
		assert.equal(all.results.find((item: Item) => item.id === "node:a_screen").description, "From Neo4j.");

		const named = (await callTool("search_nodes", { query: "b_api" })).results;
		assert.deepEqual(named[0].matchedBy, ["text", "meaning"]);
		assert.deepEqual(named.find((item: Item) => item.id === "node:a_screen").matchedBy, ["meaning"]);

		const screens = await callTool("search_nodes", { query: "anything", type: "screen" });
		assert.deepEqual(screens.results.map((item: Item) => item.id), ["node:a_screen"]);
	});

	it("search_nodes text finds exact names in the graph", async () => {
		await seedGraph({ nodes: [node("permit_api", "api", "Permit API"), node("permit_screen", "screen", "Permit Screen")] });

		const result = await callTool("search_nodes", { query: "permit api", match: "text" });

		assert.equal(result.match, "text");
		assert.equal(result.results[0].id, "node:permit_api");
		assert.deepEqual((await callTool("search_nodes", { query: "permit", match: "text", type: "screen" })).results.map((item: Item) => item.id), ["node:permit_screen"]);
	});

	it("search_relations returns relations with both endpoints", async () => {
		await seedGraph({
			nodes: [node("a_screen", "screen", "A Screen"), node("b_api", "api", "B API")],
			relations: [relation("a_screen", "uses", "b_api", "during onboarding")],
		});

		const { results } = await callTool("search_relations", { query: "uses", relationType: "uses" });

		assert.equal(results.length, 1);
		assert.equal(results[0].relation, "uses");
		assert.equal(results[0].information, "during onboarding");
		assert.deepEqual(results[0].source, { id: "node:a_screen", label: "A Screen", type: "screen" });
		assert.equal(results[0].target.label, "B API");
	});

	it("get_node groups relations by direction and type and lists pending changes", async () => {
		await seedGraph({
			nodes: [node("a_screen", "screen", "A Screen"), node("b_api", "api", "B API"), node("c_flow", "screen", "C Flow")],
			relations: [relation("a_screen", "uses", "b_api"), relation("c_flow", "uses", "a_screen")],
		});
		await propose("NODE_UPDATE|a_screen|A Screen|screen|New detail.||");

		const result = await callTool("get_node", { node: "a_screen" });

		assert.equal(result.node.id, "node:a_screen");
		assert.equal(result.relationCount, 2);
		assert.equal(result.outgoing.uses[0].target.id, "node:b_api");
		assert.equal(result.incoming.uses[0].source.id, "node:c_flow");
		assert.equal(result.pendingChanges.length, 1);
		assert.equal(result.pendingChanges[0].verified, false);
		assert.equal(result.pendingChanges[0].changes[0].proposed.description, "New detail.");
		assert.equal((await callTool("get_node", { node: "node:a_screen", includePending: false })).pendingChanges, undefined);
	});

	it("get_node points to search_nodes when the node does not exist", async () => {
		const result = await client.callTool({ name: "get_node", arguments: { node: "missing_thing" } });

		assert.equal(result.isError, true);
		assert.match(toolText(result), /search_nodes/);
	});

	it("get_schema reports types with counts, totals, and types no longer approved", async () => {
		await seedGraph({
			nodes: [node("a_screen", "screen"), node("b_screen", "screen"), node("w", "gadget")],
			relations: [relation("a_screen", "uses", "b_screen")],
		});

		const schema = await callTool("get_schema", {});

		assert.equal(schema.nodeTypes.find((type: Named) => type.name === "screen").nodeCount, 2);
		assert.equal(schema.nodeTypes.find((type: Named) => type.name === "api").nodeCount, 0);
		assert.equal(schema.relationTypes.find((type: Named) => type.name === "uses").relationCount, 1);
		assert.deepEqual(schema.unapprovedTypesInGraph.nodeTypes, [{ type: "gadget", count: 1 }]);
		assert.deepEqual(schema.totals, { nodes: 3, relations: 1 });
		assert.match(schema.fieldGuidance, /\S/);
	});

	it("search_proposals returns unverified summaries with refs", async () => {
		await propose("NODE_CREATE|a_screen|A|screen|||");

		const { results } = await callTool("search_proposals", { query: "A screen" });

		assert.equal(results.length, 1);
		assert.equal(results[0].verified, false);
		assert.match(results[0].ref, /^#[0-9a-f]{6}$/);
		assert.equal(results[0].counts.nodes, 1);
	});

	it("list_proposals filters every pending proposal before the limit", async () => {
		await propose("NODE_CREATE|a_screen|A|screen|||");
		await propose("NODE_CREATE|alice|Alice|person|||AMBIGUITY:two users match");
		await propose("NODE_DELETE|old_screen|");

		assert.equal((await callTool("list_proposals", {})).total, 3);
		const ambiguous = await callTool("list_proposals", { signal: "ambiguity" });
		assert.equal(ambiguous.total, 1);
		assert.equal(ambiguous.results[0].signals.ambiguity, 1);
		const deletes = await callTool("list_proposals", { operation: "delete", limit: 1 });
		assert.equal(deletes.total, 1);
		assert.equal(deletes.results[0].counts.nodeDeletes, 1);
		assert.equal((await callTool("list_proposals", { operation: "create", limit: 1 })).total, 2);
	});

	it("get_proposal shows every record next to its current graph value", async () => {
		await seedGraph({ nodes: [node("a_screen", "screen", "A Screen", "Old.")] });
		const stored = await propose("NODE_UPDATE|a_screen|A Screen|screen|New.||", "NODE_CREATE|b_api|B API|api|||");

		const review = await callTool("get_proposal", { ref: stored.ref });

		assert.equal(review.ref, stored.ref);
		assert.equal(review.verified, false);
		assert.match(review.proposal.llmResponse, /NODE_UPDATE\|a_screen/);
		const update = review.changes.find((change: Item) => change.id === "node:a_screen");
		assert.equal(update.operation, "update");
		assert.equal(update.current.description, "Old.");
		assert.equal(update.proposed.description, "New.");
		assert.equal(review.changes.find((change: Item) => change.id === "node:b_api").current, null);
	});
});

// A small dependency graph: two screens use an API that calls a bureau; a flow contains one screen.
const exploreGraphFixture = () => seedGraph({
	nodes: [
		node("booking_screen", "screen", "Booking Screen"),
		node("kiosk_screen", "screen", "Kiosk Screen"),
		node("permit_api", "api", "Permit API"),
		node("bureau_api", "api", "Bureau API"),
		node("onboarding_flow", "screen", "Onboarding Flow"),
	],
	relations: [
		relation("booking_screen", "uses", "permit_api"),
		relation("kiosk_screen", "uses", "permit_api"),
		relation("permit_api", "invokes", "bureau_api"),
		relation("onboarding_flow", "owned_by", "booking_screen"),
	],
});

describe("MCP graph exploration", () => {
	it("explore_graph walks out from a node with hop distances", async () => {
		await exploreGraphFixture();

		const result = await callTool("explore_graph", { from: "permit_api", depth: 2 });

		const distance = Object.fromEntries(result.nodes.map((item: Item) => [item.id, item.distance]));
		assert.deepEqual(distance, {
			"node:permit_api": 0,
			"node:booking_screen": 1,
			"node:kiosk_screen": 1,
			"node:bureau_api": 1,
			"node:onboarding_flow": 2,
		});
		assert.equal(result.relations.length, 4);
		assert.equal(result.truncated, false);
	});

	it("explore_graph direction in finds what uses a node; out finds what it uses", async () => {
		await exploreGraphFixture();

		const users = await callTool("explore_graph", { from: "node:permit_api", direction: "in" });
		assert.deepEqual(users.nodes.filter((item: Item) => item.distance === 1).map((item: Item) => item.id).sort(), ["node:booking_screen", "node:kiosk_screen"]);

		const uses = await callTool("explore_graph", { from: "permit_api", direction: "out" });
		assert.deepEqual(uses.nodes.filter((item: Item) => item.distance === 1).map((item: Item) => item.id), ["node:bureau_api"]);
	});

	it("explore_graph filters relation and node types, and reports truncation", async () => {
		await exploreGraphFixture();

		const onlyUses = await callTool("explore_graph", { from: "permit_api", depth: 3, relationTypes: ["uses"] });
		assert.deepEqual(onlyUses.nodes.map((item: Item) => item.id).sort(), ["node:booking_screen", "node:kiosk_screen", "node:permit_api"]);

		const onlyApis = await callTool("explore_graph", { from: "permit_api", depth: 2, nodeTypes: ["api"] });
		assert.deepEqual(onlyApis.nodes.map((item: Item) => item.id).sort(), ["node:bureau_api", "node:permit_api"]);

		const cut = await callTool("explore_graph", { from: "permit_api", depth: 2, limit: 2 });
		assert.equal(cut.nodes.length, 2);
		assert.equal(cut.truncated, true);
	});

	it("explore_graph walks out from several nodes into one result", async () => {
		await exploreGraphFixture();
		const single = async (from: string) => (await callTool("explore_graph", { from, depth: 1 }));
		const [api, other] = [await single("permit_api"), await single("booking_screen")];

		const both = await callTool("explore_graph", { from: ["permit_api", "node:booking_screen", "node:permit_api"], depth: 1 });

		assert.deepEqual(both.from, ["node:permit_api", "node:booking_screen"]);
		const ids = both.nodes.map((item: { id: string }) => item.id);
		assert.deepEqual([...ids].sort(), [...new Set([...api.nodes, ...other.nodes].map((item) => item.id))].sort());
		assert.equal(new Set(both.relations.map((item: { id: string }) => item.id)).size, both.relations.length, "a relation found from both sides is listed once");
		assert.deepEqual(both.nodes.filter((item: { distance: number }) => item.distance === 0).map((item: { id: string }) => item.id).sort(), ["node:booking_screen", "node:permit_api"]);
	});

	it("explore_graph always returns the start nodes, also above the limit", async () => {
		await exploreGraphFixture();
		const result = await callTool("explore_graph", { from: ["permit_api", "booking_screen"], limit: 1 });
		assert.deepEqual(result.nodes.map((item: { id: string }) => item.id).sort(), ["node:booking_screen", "node:permit_api"]);
		assert.equal(result.truncated, true);
	});

	it("explore_graph names every unknown start node, and refuses an empty list", async () => {
		await exploreGraphFixture();
		const message = await callToolError("explore_graph", { from: ["permit_api", "nothing_here", "nor_here"] });
		assert.match(message, /node:nothing_here, node:nor_here/);
		assert.doesNotMatch(message, /permit_api/);
		await callToolError("explore_graph", { from: [] });
	});

	it("explore_graph points to search_nodes for an unknown start node", async () => {
		assert.match(await callToolError("explore_graph", { from: "nothing_here" }), /search_nodes/);
	});

	it("find_paths returns the shortest connection with a readable summary", async () => {
		await exploreGraphFixture();

		const result = await callTool("find_paths", { from: "kiosk_screen", to: "onboarding_flow" });

		assert.equal(result.paths.length, 1);
		assert.equal(result.paths[0].length, 3);
		assert.equal(result.paths[0].summary, "Kiosk Screen -[uses]-> Permit API <-[uses]- Booking Screen <-[owned_by]- Onboarding Flow");
		assert.deepEqual(result.paths[0].nodes.map((item: Item) => item.id), ["node:kiosk_screen", "node:permit_api", "node:booking_screen", "node:onboarding_flow"]);
	});

	it("find_paths respects maxDepth and relation filters, and rejects the same node twice", async () => {
		await exploreGraphFixture();

		assert.deepEqual((await callTool("find_paths", { from: "kiosk_screen", to: "onboarding_flow", maxDepth: 2 })).paths, []);
		assert.deepEqual((await callTool("find_paths", { from: "kiosk_screen", to: "bureau_api", relationTypes: ["uses"] })).paths, []);
		assert.match(await callToolError("find_paths", { from: "permit_api", to: "node:permit_api" }), /same node/);
	});

	it("query_cypher passes the query, params, and limit to the store and returns its rows", async () => {
		const calls: { cypher: string; params: Record<string, unknown>; options: ReadOnlyQueryOptions }[] = [];
		services.graphStore.readQueryHandler = async (cypher, params, options) => {
			calls.push({ cypher, params, options });
			return { columns: ["label"], rows: [{ label: "Booking Screen" }], truncated: false };
		};

		const result = await callTool("query_cypher", { cypher: "MATCH (n:KnowledgeNode {type: $type}) RETURN n.label AS label", params: { type: "screen" }, limit: 5 });

		assert.deepEqual(result.rows, [{ label: "Booking Screen" }]);
		assert.equal(calls[0]?.params.type, "screen");
		assert.equal(calls[0]?.options.limit, 5);
		assert.equal(calls[0]?.options.timeoutMs, 10000);
	});

	it("query_cypher reports the store's refusal as an invalid request", async () => {
		services.graphStore.readQueryHandler = async () => {
			throw Object.assign(new Error("query_cypher runs read-only queries only"), { status: 400 });
		};

		assert.match(await callToolError("query_cypher", { cypher: "CREATE (n) RETURN n" }), /read-only queries only/);
	});
});

// stdout is the MCP connection over stdio (see routeConsoleToStderr()). Runs in a child process, so the test
// runner's own console is untouched: every console method must write to stderr, and protocol writes to
// process.stdout must still reach stdout.
describe("MCP process console", () => {
	it("sends every console method to stderr and leaves stdout to the protocol", () => {
		const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
		const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
			const { routeConsoleToStderr } = await import(${JSON.stringify(pathToFileURL(path.join(root, "src/apps/mcp/server.ts")).href)});
			const held = console;
			routeConsoleToStderr();
			console.log("log"); console.info("info"); console.debug("debug"); console.warn("warn"); console.error("error");
			console.dir({ dir: 1 }); console.dirxml("dirxml"); console.table([{ table: 1 }]); console.trace("trace");
			console.group("group"); console.groupEnd(); console.count("count"); console.time("time"); console.timeLog("time");
			console.timeEnd("time"); console.assert(false, "assert");
			held.debug("held reference");
			process.stdout.write('{"jsonrpc":"2.0"}\\n');
		`], { cwd: root, encoding: "utf8" });

		assert.equal(child.status, 0, child.stderr);
		assert.equal(child.stdout, '{"jsonrpc":"2.0"}\n', "only the protocol write reaches stdout");
		for (const marker of ["log", "info", "debug", "warn", "error", "dir: 1", "dirxml", "table", "Trace: trace", "group", "count: 1", "time:", "assert", "held reference"]) {
			assert.ok(child.stderr.includes(marker), `${marker} goes to stderr`);
		}
	});
});

describe("MCP graph jobs", () => {
	it("get_job_prompt prepares the scanner prompt around a named node, the same prompts the web job sends to its LLM", async () => {
		await exploreGraphFixture();

		const result = await callTool("get_job_prompt", { job: "scanner", node: "permit_api", depth: 1 });

		assert.equal(result.job, "scanner");
		assert.equal(result.anchorNode.id, "node:permit_api");
		assert.deepEqual(result.neighbourhood, { nodes: 4, relations: 3 });
		assert.match(result.prompt, /^Job: Graph scanner/);
		assert.ok(result.prompt.includes("node:bureau_api"), "the neighbourhood is in the prompt");
		assert.ok(!result.prompt.includes("node:onboarding_flow"), "two hops away is outside depth 1");
		assert.match(result.instructions, /does not store job results/);

		await services.jobsService.runJob({ jobType: "scanner", depth: 1, nodeId: "node:permit_api" });
		assert.equal(services.llmProvider.requests.length, 1);
		assert.equal(services.llmProvider.requests[0]?.systemPrompt, result.systemPrompt);
		assert.equal(services.llmProvider.requests[0]?.prompt, result.prompt);
	});

	it("get_job_prompt picks a random node when none is given", async () => {
		await exploreGraphFixture();

		const result = await callTool("get_job_prompt", { job: "nugget" });

		assert.equal(result.job, "nugget");
		assert.ok(["node:booking_screen", "node:kiosk_screen", "node:permit_api", "node:bureau_api", "node:onboarding_flow"].includes(result.anchorNode.id));
		assert.equal(result.depth, 2);
		assert.match(result.prompt, /^Job: Knowledge nugget/);
		assert.equal(services.llmProvider.requests.length, 0, "MCP never calls an LLM");
	});

	it("get_job_prompt names an unknown node and refuses an unknown job", async () => {
		await exploreGraphFixture();

		assert.match(await callToolError("get_job_prompt", { job: "scanner", node: "no_such_node" }), /Node not found: node:no_such_node/);
		assert.match(await callToolError("get_job_prompt", { job: "cleanup" }), /scanner|nugget|Invalid/);
	});

	it("get_job_prompt says so when the graph is empty", async () => {
		assert.match(await callToolError("get_job_prompt", { job: "scanner" }), /does not contain any active nodes/);
	});
});

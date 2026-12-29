// Scope dimensions: the record column, validation, storage (dimensions a record leaves out are kept), the review
// signals for scope changes and out-of-scope nodes, and per-dimension filtering in Ask and the MCP read tools.
import assert from "node:assert/strict";
import fs from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { normalizeGraphPayload } from "../src/core/ingestion/graphPayload.ts";
import { extractCustomGraph, formatGraphRecords } from "../src/core/ingestion/recordSyntax.ts";
import { createMcpServer } from "../src/apps/mcp/server.ts";
import { formatScope, matchesScope, mergeScope, parseScope } from "../src/core/contracts/scope.ts";
import { createApp } from "../src/apps/api/server.ts";
import type { GraphNode, GraphRelation } from "../src/core/contracts/records.ts";
import { TEST_SCHEMA, createTestServices, node, records, relation, startHttp, toolText } from "./helpers/testServices.ts";
import type { TestHttp } from "./helpers/testServices.ts";

const SCOPE_FIELD = {
	name: "scope",
	description: "Where the item belongs.",
	guidance: ["A unit concept gets the unit as a name prefix, for example roofing_intake_screen."],
	dimensions: [
		{ name: "bu", label: "Business unit", description: "Business units.", allowedValues: ["roofing", "electrical", "plumbing", "appliance", "pest"] },
		{ name: "module", label: "Module", description: "Horizontal module teams.", allowedValues: ["warranty", "payments"] },
	],
};
const SCOPED_SCHEMA = {
	...TEST_SCHEMA,
	nodeProperties: { fields: [SCOPE_FIELD] },
	relationshipProperties: { fields: [SCOPE_FIELD] },
};

const services = await createTestServices({ mode: "auto", scope: { nodes: true, relations: true } });
const writeScopedSchema = () => fs.writeFileSync(services.schemaPath, `${JSON.stringify(SCOPED_SCHEMA, null, "\t")}\n`);
writeScopedSchema();
const client = new Client({ name: "mindmesh-test", version: "0.0.0" });
let http: TestHttp;

before(async () => {
	http = await startHttp(createApp(services));
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	await createMcpServer({ ...services, llmProvider: null }).connect(serverTransport);
	await client.connect(clientTransport);
});
after(async () => {
	await client.close();
	await http.close();
	services.cleanUp();
});
beforeEach(() => {
	services.reset();
	writeScopedSchema();
});

const scoped = (name: string, type: string, scope: string[], label = name) => ({ ...node(name, type, label), scope });

async function seedGraph({ nodes = [], relations = [] }: { nodes?: GraphNode[]; relations?: GraphRelation[] }) {
	services.graphStore.seed({ nodes, relations });
	await services.vectorStore.upsertGraphIndex({ nodes, relations });
}

// Tool results are JSON text; the assertions check their shape, so the parsed result is left untyped.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function callTool(name: string, args: Record<string, unknown>): Promise<any> {
	const result = await client.callTool({ name, arguments: args });
	assert.notEqual(result.isError, true, toolText(result));
	return JSON.parse(toolText(result));
}

const ingest = (text: string, scope: string | Record<string, string> = "") => http.post("/api/ingest", { text, userName: "tester", scope });

describe("Scope rules", () => {
	it("parses, formats, and merges dimension entries", () => {
		assert.deepEqual(parseScope("bu:ROOFING,electrical; module:warranty"), ["bu:electrical", "bu:roofing", "module:warranty"]);
		assert.deepEqual(parseScope({ bu: "roofing", module: "" }), ["bu:roofing"]);
		assert.deepEqual(parseScope(["module:warranty", "bu:roofing"]), ["bu:roofing", "module:warranty"]);
		assert.equal(formatScope(["module:warranty", "bu:roofing", "bu:electrical"]), "bu:electrical,roofing;module:warranty");
		assert.deepEqual(mergeScope(["bu:roofing", "module:warranty"], "bu:electrical"), ["bu:electrical", "module:warranty"], "a stated dimension replaces, the others are kept");
		assert.deepEqual(mergeScope(["bu:roofing"], ""), ["bu:roofing"]);
	});

	it("matches each filtered dimension: the value, or no value stated", () => {
		assert.equal(matchesScope(["bu:electrical", "bu:roofing"], "bu:roofing"), true);
		assert.equal(matchesScope([], "bu:roofing"), true);
		assert.equal(matchesScope(["module:warranty"], "bu:roofing"), true, "no bu stated");
		assert.equal(matchesScope(["bu:electrical", "module:warranty"], "bu:roofing"), false);
		assert.equal(matchesScope(["bu:roofing"], "bu:roofing;module:payments"), true, "no module stated");
		assert.equal(matchesScope(["bu:roofing", "module:warranty"], "bu:roofing;module:payments"), false);
		assert.equal(matchesScope(["bu:electrical"], ""), true);
	});

	it("reads and writes the scope column before metadata", () => {
		const text = records(
			"NODE_CREATE|roofing_intake_screen|Intake Screen|screen||bu:roofing;module:warranty|AMBIGUITY:check",
			"RELATION_CREATE|roofing_intake_screen|permit_api|uses|||bu:electrical,roofing|",
		);
		const payload = normalizeGraphPayload(extractCustomGraph(text), { schema: SCOPED_SCHEMA });

		assert.deepEqual(payload.nodes[0].scope, ["bu:roofing", "module:warranty"]);
		assert.equal(payload.nodes[0].metadata, "AMBIGUITY:check");
		assert.deepEqual(payload.relations[0].scope, ["bu:electrical", "bu:roofing"]);
		assert.match(formatGraphRecords(payload), /NODE_CREATE\|roofing_intake_screen\|Intake Screen\|screen\|\|bu:roofing;module:warranty\|AMBIGUITY:check/);
		assert.match(formatGraphRecords(payload), /RELATION_CREATE\|roofing_intake_screen\|permit_api\|uses\|\|\|bu:electrical,roofing\|/);
	});

	it("treats values without a dimension, unknown dimensions, and unknown values as schema violations", () => {
		const payload = normalizeGraphPayload(extractCustomGraph(records(
			"NODE_CREATE|a_screen|A|screen||roofing|",
			"NODE_CREATE|b_screen|B|screen||team:x|",
			"NODE_CREATE|c_screen|C|screen||bu:xx|",
			"NODE_CREATE|d_screen|D|screen||bu:common|",
		)), { schema: SCOPED_SCHEMA });

		assert.deepEqual(payload.schemaViolations.map((violation) => violation.kind), ["scope", "scope", "scope", "scope"]);
		assert.match(payload.schemaViolations[0].message, /"roofing" without a dimension \(write bu:roofing\)/);
		assert.match(payload.schemaViolations[1].message, /unknown scope dimension "team"/);
		assert.match(payload.schemaViolations[2].message, /unknown bu value "xx"/);
		assert.match(payload.schemaViolations[3].message, /unknown bu value "common"/, "there is no common value");
	});
});

describe("Scope in ingest and storage", () => {
	it("stores scope in the graph and as vector metadata flags for every declared dimension", async () => {
		services.llmProvider.nextResponse = records("NODE_CREATE|roofing_intake_screen|Intake Screen|screen||bu:roofing|", "NODE_CREATE|permit_api|Permit API|api|||");

		const response = await ingest("Pest Intake screen.", "bu:roofing");

		assert.equal(response.body.status, "applied");
		assert.deepEqual((await services.graphStore.getNode("node:roofing_intake_screen"))!.scope, ["bu:roofing"]);
		const vectors = await (await services.vectorStore.getNodeCollection()).get({ ids: ["node:roofing_intake_screen", "node:permit_api"] });
		const [first, second] = vectors.metadatas;
		assert.equal(first?.["scope:bu:roofing"], true);
		assert.equal(first?.["scoped:bu"], true);
		assert.equal(first?.["scoped:module"], false);
		assert.equal(second?.["scoped:bu"], false);
		assert.equal(first?.scope, "bu:roofing");
	});

	it("keeps the stored scope when an update leaves it blank", async () => {
		await seedGraph({ nodes: [scoped("roofing_intake_screen", "screen", ["bu:roofing"])] });
		services.llmProvider.nextResponse = records("NODE_UPDATE|roofing_intake_screen|Intake Screen|screen|New detail.||");

		const response = await ingest("More about the Pest Intake screen.", "bu:roofing");

		assert.equal(response.body.status, "applied");
		const stored = (await services.graphStore.getNode("node:roofing_intake_screen"))!;
		assert.deepEqual(stored.scope, ["bu:roofing"]);
		assert.equal(stored.description, "New detail.");
	});

	it("adds a dimension without touching the others and without review", async () => {
		await seedGraph({ nodes: [scoped("dedupe_rule", "api", ["bu:electrical", "bu:roofing"])] });
		services.llmProvider.nextResponse = records("NODE_UPDATE|dedupe_rule|Dedupe Rule|api||module:warranty|");

		const response = await ingest("The dedupe rule is owned by Warranty.", "module:warranty");

		assert.equal(response.body.status, "applied", response.body.reviewReasons?.join("; "));
		assert.deepEqual((await services.graphStore.getNode("node:dedupe_rule"))!.scope, ["bu:electrical", "bu:roofing", "module:warranty"]);
	});

	it("sends a change of a stated dimension to review", async () => {
		await seedGraph({ nodes: [scoped("apex_util", "api", ["bu:roofing", "module:warranty"])] });
		services.llmProvider.nextResponse = records("NODE_UPDATE|apex_util|Apex Util|api||bu:electrical|");

		const response = await ingest("Electrical uses the util.", "");

		assert.equal(response.body.status, "pending_hitl");
		assert.ok(response.body.reviewReasons.some((reason: string) => reason.includes("ambiguity")), response.body.reviewReasons.join("; "));
		assert.match(response.body.hitlNote.document, /bu of "apex_util" changes from roofing to electrical/);
		assert.doesNotMatch(response.body.hitlNote.document, /module of/);
		assert.deepEqual((await services.graphStore.getNode("node:apex_util"))!.scope, ["bu:roofing", "module:warranty"]);
	});

	it("names the ingest scope in the prompt but does not filter the context by it", async () => {
		await seedGraph({
			nodes: [
				scoped("roofing_intake_screen", "screen", ["bu:roofing"], "Pest Intake"),
				scoped("electrical_intake_screen", "screen", ["bu:electrical"], "Electrical Intake"),
				scoped("shared_api", "api", [], "Shared API"),
			],
		});

		await ingest("The Intake screen.", { bu: "roofing", module: "warranty" });

		const prompt = services.llmProvider.requests[0].systemPrompt;
		assert.match(prompt, /Selected scope for this input: bu:roofing;module:warranty\. Read the input as knowledge of that scope/);
		assert.match(prompt, /\[node:roofing_intake_screen\] Pest Intake \(type: screen, name: roofing_intake_screen, scope: bu:roofing\)/);
		assert.match(prompt, /\[node:electrical_intake_screen\] Electrical Intake \(type: screen, name: electrical_intake_screen, scope: bu:electrical\)/);
		assert.match(prompt, /node:shared_api/);
		assert.match(prompt, /- bu: Business units\. \(allowed values: roofing, electrical, plumbing, appliance, pest\)/, "dimensions are in the field guidance");
		assert.match(prompt, /SCOPE RULES:[\s\S]*^- A unit concept gets the unit as a name prefix, for example roofing_intake_screen\.$/m, "scope guidance from the schema follows the generic scope rules");
		assert.equal(prompt.match(/A unit concept gets the unit as a name prefix/g)?.length, 2, "node and relation guidance (both switched on)");
		assert.doesNotMatch(prompt, /\{\{SCOPE_GUIDANCE\}\}/);
		assert.doesNotMatch(prompt, /common/);
	});

	it("flags records that touch existing nodes scoped outside the ingest scope", async () => {
		await seedGraph({
			nodes: [
				scoped("roofing_intake_screen", "screen", ["bu:roofing"]),
				scoped("electrical_intake_screen", "screen", ["bu:electrical"]),
				scoped("warranty_rule", "api", ["module:warranty"]),
				scoped("otp_cmp", "api", []),
			],
		});
		services.llmProvider.nextResponse = records(
			"NODE_UPDATE|roofing_intake_screen|Intake|screen|Edited from Electrical.||",
			"RELATION_CREATE|roofing_intake_screen|otp_cmp|uses||||",
			"RELATION_CREATE|electrical_intake_screen|warranty_rule|uses||||",
		);

		const response = await ingest("Electrical text that mentions Roofing.", "bu:electrical");

		assert.equal(response.body.status, "pending_hitl");
		const text = response.body.hitlNote.document;
		assert.match(text, /NODE_UPDATE\|roofing_intake_screen.*AMBIGUITY: "roofing_intake_screen" is scoped bu:roofing, outside this input's scope bu:electrical/);
		assert.match(text, /RELATION_CREATE\|roofing_intake_screen\|otp_cmp.*AMBIGUITY: this relation uses "roofing_intake_screen" \(scoped bu:roofing\), outside this input's scope bu:electrical/);
		assert.match(text, /^RELATION_CREATE\|electrical_intake_screen\|warranty_rule\|uses\|\|\|\|$/m, "own-unit nodes and nodes stating no bu are not flagged");
	});

	it("does not flag out-of-scope nodes when the ingest has no scope", async () => {
		await seedGraph({ nodes: [scoped("roofing_intake_screen", "screen", ["bu:roofing"])] });
		services.llmProvider.nextResponse = records("NODE_UPDATE|roofing_intake_screen|Intake|screen|More.||");

		const response = await ingest("Text.", "");

		assert.equal(response.body.status, "applied");
	});

	it("stores the ingest scope on a proposal and regenerates with it", async () => {
		services.ingestionService.ingestion.mode = "hitl";
		services.llmProvider.nextResponse = records("NODE_CREATE|plumbing_home_screen|Home|screen||bu:plumbing|");
		const response = await ingest("Plumbing home screen.", "bu:plumbing");
		const noteId = response.body.hitlNote.id;

		const { note } = (await http.get(`/api/hitl/notes/${encodeURIComponent(noteId)}`)).body;
		assert.equal(note.scope, "bu:plumbing");
		assert.equal((await http.get("/api/hitl/notes")).body.notes[0].scope, "bu:plumbing");

		services.llmProvider.nextResponse = records("NODE_CREATE|plumbing_home_screen|Home Screen|screen||bu:plumbing|");
		await http.post(`/api/hitl/notes/${encodeURIComponent(noteId)}/regenerate`, { reviewerNotes: "Rename.", reviewedBy: "owner" });
		assert.match(services.llmProvider.requests.at(-1)!.systemPrompt, /Selected scope for this input: bu:plumbing\./);
	});

	it("rejects an invalid ingest scope", async () => {
		for (const [scope, message] of [["bu:xx", /unknown bu value "xx"/], ["roofing", /without a dimension/], ["bu:roofing,electrical", /one bu value at most/]] as [string, RegExp][]) {
			const response = await ingest("Text.", scope);

			assert.equal(response.status, 400, scope);
			assert.match(response.body.error, message);
		}
	});
});

describe("Scope in direct edits", () => {
	it("writes scope exactly as submitted, including clearing it", async () => {
		await seedGraph({ nodes: [scoped("a_screen", "screen", ["bu:roofing", "module:warranty"])] });

		const cleared = await http.put("/api/hitl/nodes/node%3Aa_screen", { label: "A", type: "screen", scope: [], reviewedBy: "owner" });

		assert.equal(cleared.status, 200);
		assert.deepEqual((await services.graphStore.getNode("node:a_screen"))!.scope, []);
		const set = await http.put("/api/hitl/nodes/node%3Aa_screen", { label: "A", type: "screen", scope: ["bu:electrical", "bu:roofing"], reviewedBy: "owner" });
		assert.equal(set.status, 200);
		assert.deepEqual((await services.graphStore.getNode("node:a_screen"))!.scope, ["bu:electrical", "bu:roofing"]);
	});

	it("drops the vector flags of removed scope values and dimensions", async () => {
		await seedGraph({ nodes: [scoped("a_screen", "screen", ["bu:roofing", "module:warranty"])] });

		await http.put("/api/hitl/nodes/node%3Aa_screen", { label: "A", type: "screen", scope: ["bu:electrical"], reviewedBy: "owner" });

		const search = async (scope: Record<string, string>) => toolText(await client.callTool({ name: "search_nodes", arguments: { query: "A", scope } }));
		assert.doesNotMatch(await search({ bu: "roofing" }), /node:a_screen/);
		assert.match(await search({ bu: "electrical" }), /node:a_screen/);
		assert.match(await search({ module: "payments" }), /node:a_screen/, "module is no longer stated");
	});

	it("rejects an invalid scope in a form edit", async () => {
		await seedGraph({ nodes: [node("a_screen", "screen")] });

		const response = await http.put("/api/hitl/nodes/node%3Aa_screen", { label: "A", type: "screen", scope: ["roofing"], reviewedBy: "owner" });

		assert.equal(response.status, 400);
		assert.match(response.body.error, /without a dimension/);
	});
});

describe("Scope filters for reads", () => {
	beforeEach(async () => {
		await seedGraph({
			nodes: [
				scoped("roofing_intake_screen", "screen", ["bu:roofing"]),
				scoped("electrical_intake_screen", "screen", ["bu:electrical"]),
				scoped("shared_api", "api", []),
				scoped("warranty_rule", "api", ["module:warranty"]),
				scoped("warranty_electrical_rule", "api", ["bu:electrical", "module:warranty"]),
			],
			relations: [
				relation("roofing_intake_screen", "uses", "shared_api"),
				relation("electrical_intake_screen", "uses", "shared_api"),
				{ ...relation("shared_api", "invokes", "warranty_rule"), scope: ["bu:electrical"] },
			],
		});
	});

	it("search_nodes keeps nodes stating the value or no value in each filtered dimension", async () => {
		for (const match of ["hybrid", "text"]) {
			const byUnit = await callTool("search_nodes", { query: "_", match, scope: { bu: "roofing" } });
			assert.deepEqual(byUnit.results.map((item: { id: string }) => item.id).sort(), ["node:roofing_intake_screen", "node:shared_api", "node:warranty_rule"], match);

			const byBoth = await callTool("search_nodes", { query: "_", match, scope: { bu: "electrical", module: "payments" } });
			assert.deepEqual(byBoth.results.map((item: { id: string }) => item.id).sort(), ["node:electrical_intake_screen", "node:shared_api"], match);
		}
	});

	it("explore_graph does not follow nodes or relations that fail the filter", async () => {
		const result = await callTool("explore_graph", { from: "shared_api", depth: 1, scope: { bu: "roofing" } });

		assert.deepEqual(result.nodes.map((item: { id: string }) => item.id).sort(), ["node:roofing_intake_screen", "node:shared_api"]);
	});

	it("search_context and Ask use the scope filter", async () => {
		const context = await callTool("search_context", { query: "Intake", depth: 0, scope: { bu: "electrical" } });
		assert.ok(context.entryNodes.every((entry: { id: string }) => entry.id !== "node:roofing_intake_screen"));
		assert.equal(context.scope, "bu:electrical");

		const answer = await http.post("/api/ask", { text: "Intake?", scope: "bu:electrical" });
		assert.equal(answer.status, 200);
		assert.ok(answer.body.entryNodes.every((entry: { id: string }) => entry.id !== "node:roofing_intake_screen"));
	});

	it("keeps pending proposals of other units out of filtered context", async () => {
		services.ingestionService.ingestion.mode = "hitl";
		await callTool("submit_ingest", { records: records("NODE_CREATE|roofing_pending_screen|Pending|screen||bu:roofing|"), text: "Roofing pending.", scope: { bu: "roofing", module: "" }, author: "Asha" });
		await callTool("submit_ingest", { records: records("NODE_CREATE|electrical_pending_screen|Pending|screen||bu:electrical|"), text: "Electrical pending.", scope: { bu: "electrical", module: "" }, author: "Asha" });

		const context = await callTool("search_context", { query: "Pending", includePending: true, scope: { bu: "roofing" } });

		assert.deepEqual(context.pending.proposals.map((proposal: { author: string }) => proposal.author), ["Asha"]);
		assert.match(context.pending.context, /roofing_pending_screen/);
		assert.doesNotMatch(context.pending.context, /electrical_pending_screen/);
	});

	it("get_ingest_prompt requires a value for every dimension and passes the scope on", async () => {
		const missing = await client.callTool({ name: "get_ingest_prompt", arguments: { text: "Intake.", scope: { bu: "roofing" } } });
		assert.equal(missing.isError, true);

		const result = await callTool("get_ingest_prompt", { text: "The Intake screen.", scope: { bu: "roofing", module: "" } });
		assert.equal(result.scope, "bu:roofing");
		assert.match(result.extractionSystemPrompt, /Selected scope for this input: bu:roofing\./);
		assert.ok(result.retrievedNodes.some((item: { id: string }) => item.id === "node:electrical_intake_screen"), "other units are in the context");
	});

	it("submit_ingest stores the scope on the proposal, and list_proposals filters by it", async () => {
		services.ingestionService.ingestion.mode = "hitl";
		const result = await callTool("submit_ingest", { records: records("NODE_CREATE|appliance_x_screen|X|screen||bu:appliance|"), text: "Appliance X.", scope: { bu: "appliance", module: "" }, author: "Asha" });
		await callTool("submit_ingest", { records: records("NODE_CREATE|roofing_y_screen|Y|screen||bu:roofing|"), text: "Roofing Y.", scope: { bu: "roofing", module: "" }, author: "Asha" });

		const proposals = await callTool("list_proposals", { scope: { bu: "appliance" } });
		assert.equal(proposals.total, 1);
		assert.equal(proposals.results[0].ref, result.ref);
		assert.equal(proposals.results[0].scope, "bu:appliance");
	});
});

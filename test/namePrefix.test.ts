// Node type name prefixes (schema nodeTypes[].namePrefix): shown in the prompt, kept by the schema editor, and
// enforced for new nodes only, so Salesforce artefacts of different types that share an API name get different ids.
import assert from "node:assert/strict";
import fs from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import { createApp } from "../src/apps/api/server.ts";
import { TEST_SCHEMA, createTestServices, node, records, startHttp } from "./helpers/testServices.ts";
import type { TestHttp } from "./helpers/testServices.ts";

const PREFIX_SCHEMA = {
	...TEST_SCHEMA,
	nodeTypes: [
		...TEST_SCHEMA.nodeTypes,
		{ name: "apex_class", description: "An Apex class.", namePrefix: "apex_" },
		{ name: "aura_component", description: "An Aura component.", namePrefix: "aura_" },
	],
};

const services = await createTestServices({ mode: "auto" });
const writePrefixSchema = () => fs.writeFileSync(services.schemaPath, `${JSON.stringify(PREFIX_SCHEMA, null, "\t")}\n`);
let http: TestHttp;

before(async () => {
	http = await startHttp(createApp(services));
});
after(async () => {
	await http.close();
	services.cleanUp();
});
beforeEach(() => {
	services.reset();
	writePrefixSchema();
});

async function ingest(...lines: string[]) {
	services.llmProvider.nextResponse = records(...lines);
	return (await http.post("/api/ingest", { text: "AccountHelper is called by the AccountHelper component.", userName: "author" })).body;
}

describe("Name prefixes in the prompt and the schema", () => {
	it("shows each type's prefix in the schema catalog and the naming rule", async () => {
		await ingest("NODE_CREATE|a_screen|A|screen|||");

		const prompt = services.llmProvider.requests[0].systemPrompt;
		assert.match(prompt, /^- apex_class: An Apex class\. Name prefix: apex_$/m);
		assert.match(prompt, /^- screen: A UI screen\.$/m, "types without a prefix are unchanged");
		assert.match(prompt, /every new node of that type has a name that starts with that prefix/);
	});

	it("keeps prefixes through the schema editor and refuses invalid ones", async () => {
		const { body } = await http.get("/api/schema");
		assert.equal(body.schema.nodeTypes.find((type: { name: string }) => type.name === "apex_class").namePrefix, "apex_");

		const saved = await http.put("/api/schema", { schema: body.schema, expectedHash: body.contentHash });
		assert.equal(saved.status, 200);
		assert.equal(services.readSchema().nodeTypes.find((type) => type.name === "aura_component")!.namePrefix, "aura_");

		const nodeTypes = body.schema.nodeTypes.map((type: { name: string }) => (type.name === "screen" ? { ...type, namePrefix: "Screen" } : type));
		const invalid = await http.put("/api/schema", { schema: { ...body.schema, nodeTypes }, expectedHash: saved.body.contentHash });
		assert.equal(invalid.status, 400);
		assert.match(invalid.body.error, /Name prefix "screen" of node type screen must be lowercase letters and digits ending with "_"/);
	});

	it("lists the prefix in the schema overview (MCP get_schema)", async () => {
		const overview = await services.graphReadService.getSchemaOverview();
		assert.equal(overview.nodeTypes.find((type) => type.name === "apex_class")!.namePrefix, "apex_");
		assert.equal(overview.nodeTypes.find((type) => type.name === "screen")!.namePrefix, undefined);
	});
});

describe("The name prefix check", () => {
	it("gives same-named artefacts of two types two nodes", async () => {
		const result = await ingest(
			"NODE_CREATE|apex_account_helper|AccountHelper|apex_class|||",
			"NODE_CREATE|aura_account_helper|AccountHelper|aura_component|||",
			"RELATION_CREATE|aura_account_helper|apex_account_helper|invokes||||",
		);

		assert.equal(result.status, "applied");
		assert.ok(await services.graphStore.getNode("node:apex_account_helper"));
		assert.ok(await services.graphStore.getNode("node:aura_account_helper"));
	});

	it("sends a new node without its prefix to review, flagged, even in auto mode", async () => {
		const result = await ingest("NODE_CREATE|account_helper|AccountHelper|apex_class|||");

		assert.equal(result.status, "pending_hitl");
		assert.equal(services.graphStore.nodes.size, 0);
		assert.ok(result.schemaViolations.some((violation: { kind: string; message: string }) => violation.kind === "namePrefix" && /must have a name starting with "apex_" \(for example apex_account_helper\)/.test(violation.message)));
		const { note } = (await http.get(`/api/hitl/notes/${encodeURIComponent(result.hitlNote.id)}`)).body;
		assert.match(note.llmResponse, /AMBIGUITY: new apex_class node "account_helper" lacks the name prefix apex_; rename it to apex_account_helper\./);
	});

	it("refuses to approve it until the reviewer renames the node", async () => {
		services.ingestionService.ingestion.mode = "hitl";
		const id = (await ingest("NODE_CREATE|account_helper|AccountHelper|apex_class|||")).hitlNote.id;
		const approveUrl = `/api/hitl/notes/${encodeURIComponent(id)}/approve`;

		const refused = await http.post(approveUrl, { reviewedBy: "reviewer" });
		assert.equal(refused.status, 400);
		assert.match(refused.body.error, /must have a name starting with "apex_"/);
		assert.equal(services.graphStore.nodes.size, 0);

		const approved = await http.post(approveUrl, { reviewedBy: "reviewer", llmResponse: records("NODE_CREATE|apex_account_helper|AccountHelper|apex_class|||") });
		assert.equal(approved.status, 200, JSON.stringify(approved.body));
		assert.ok(await services.graphStore.getNode("node:apex_account_helper"));
	});

	it("never checks existing nodes, so a prefix added later does not block them", async () => {
		services.graphStore.seed({ nodes: [node("legacy_helper", "apex_class", "LegacyHelper")] });

		const result = await ingest("NODE_UPDATE|legacy_helper|LegacyHelper|apex_class|Now also validates permits.||");

		assert.equal(result.status, "applied", JSON.stringify(result.schemaViolations));
		assert.equal((await services.graphStore.getNode("node:legacy_helper"))!.description, "Now also validates permits.");
	});

	it("leaves types without a prefix alone (field naming is guidance only)", async () => {
		const result = await ingest("NODE_CREATE|mobile_number|Mobile Number|screen|||");
		assert.equal(result.status, "applied");
	});
});

describe("Forms", () => {
	it("derives a blank name from the label with the prefix", async () => {
		const response = await http.post("/api/hitl/nodes", { label: "AccountHelper", type: "apex_class", reviewedBy: "reviewer" });

		assert.equal(response.body.status, "applied");
		assert.ok(await services.graphStore.getNode("node:apex_account_helper"));

		const proposal = await http.post("/api/nodes", { label: "Lead Form", type: "aura_component", userName: "author" });
		assert.match(proposal.body.hitlNote.document, /NODE_CREATE\|aura_lead_form\|Lead Form\|aura_component/);
	});

	it("turns a direct create with a typed name lacking the prefix into a proposal", async () => {
		const response = await http.post("/api/hitl/nodes", { name: "account_helper", label: "AccountHelper", type: "apex_class", reviewedBy: "reviewer" });

		assert.equal(response.status, 202);
		assert.equal(response.body.status, "pending_hitl");
		assert.equal(services.graphStore.nodes.size, 0);
	});

	it("still edits an existing node without the prefix directly", async () => {
		services.graphStore.seed({ nodes: [node("legacy_helper", "apex_class", "LegacyHelper")] });

		const response = await http.put("/api/hitl/nodes/node:legacy_helper", { label: "LegacyHelper", type: "apex_class", description: "Edited.", reviewedBy: "reviewer" });

		assert.equal(response.body.status, "applied", JSON.stringify(response.body));
		assert.equal((await services.graphStore.getNode("node:legacy_helper"))!.description, "Edited.");
	});
});

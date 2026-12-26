// Graph job prompts: each job prompt file gets the schema sections it names, filled by the same formatters as
// extraction and read from the schema file for every job; the neighbourhood in the prompt shows each item's scope.
import assert from "node:assert/strict";
import fs from "node:fs";
import { after, beforeEach, describe, it } from "node:test";
import { buildJobSystemPrompt } from "../src/core/prompts/promptRegistry.ts";
import { formatFieldGuidance, formatProjectGuidance, formatSchemaCatalog, formatScopeGuidance, formatTypesInUse } from "../src/core/schema/graphSchema.ts";
import { TEST_SCHEMA, createTestServices, node, relation } from "./helpers/testServices.ts";

const SCOPE_FIELD = { name: "scope", description: "Business units the node belongs to.", guidance: ["A shared item lists every unit it serves."], dimensions: [{ name: "bu", description: "Units.", allowedValues: ["roofing", "electrical"] }] };
const JOB_SCHEMA = {
	...TEST_SCHEMA,
	projectGuidance: ["The project is a made-up field-service app."],
	nodeProperties: { fields: [{ name: "description", description: "What the item is and why it matters." }, SCOPE_FIELD] },
	relationshipProperties: { fields: [{ name: "information", description: "How the source relates to the target." }] },
};

const services = await createTestServices({ mode: "hitl", scope: { nodes: true, relations: true } });
const writeSchema = (schema: object) => fs.writeFileSync(services.schemaPath, `${JSON.stringify(schema, null, "\t")}\n`);
const schema = () => ({ ...JOB_SCHEMA, path: services.schemaPath });
// The prompt files may have CRLF line endings; the formatters write LF.
const lf = (text: string) => text.replace(/\r\n/g, "\n");

after(() => services.cleanUp());
beforeEach(() => {
	services.reset();
	writeSchema(JOB_SCHEMA);
	services.graphStore.seed({
		nodes: [{ ...node("booking_screen", "screen", "Booking Screen"), scope: ["bu:roofing"] }, node("permit_api", "api", "Permit API"), node("legacy_job", "batch_job", "Legacy Job")],
		relations: [relation("booking_screen", "uses", "permit_api"), relation("legacy_job", "uses", "permit_api")],
	});
});

describe("Graph job prompts", () => {
	it("the scanner gets the project, the approved types, the field guidance and the scope rules", async () => {
		const job = await services.jobsService.prepareJob({ jobType: "scanner", nodeId: "node:permit_api", depth: 1 });
		const text = lf(job.systemPrompt);

		for (const part of [formatProjectGuidance(schema()), formatSchemaCatalog(schema()), formatFieldGuidance(schema()), formatScopeGuidance(schema())]) {
			assert.ok(part && text.includes(part), `missing: ${part.slice(0, 60)}`);
		}
		assert.match(text, /scopes that break the scope rules below/);
		assert.match(text, /Scope rules:\n- A shared item lists every unit it serves\./);
		assert.doesNotMatch(text, /\{\{|\}\}/, "no placeholder or section marker is left");
	});

	it("the nugget gets the project and the types in its neighbourhood, not the field guidance or the whole schema", async () => {
		const job = await services.jobsService.prepareJob({ jobType: "nugget", nodeId: "node:permit_api", depth: 1 });
		const text = lf(job.systemPrompt);

		assert.ok(text.includes(formatProjectGuidance(schema())));
		assert.ok(text.includes([
			"Types in this neighborhood:",
			"Node types:",
			"- api: An API.",
			"- batch_job: Not an approved type.",
			"- screen: A UI screen.",
			"",
			"Relationship types:",
			"- uses: Source uses target.",
		].join("\n")), text);
		assert.ok(!text.includes("- person: A person."), "types outside the neighbourhood are left out");
		assert.ok(!text.includes(formatFieldGuidance(schema())), "no field guidance");
		assert.doesNotMatch(text, /\{\{|\}\}/);
	});

	it("the neighbourhood shows each item's scope", async () => {
		const job = await services.jobsService.prepareJob({ jobType: "scanner", nodeId: "node:permit_api", depth: 1 });

		assert.match(job.prompt, /- node:booking_screen: Booking Screen \| type=screen \| name=booking_screen \| scope=bu:roofing/);
		assert.doesNotMatch(job.prompt, /node:permit_api: Permit API[^\n]*scope=/, "an unscoped node shows no scope");
	});

	it("reads the schema file for every job, so a schema edit applies at once", async () => {
		writeSchema({ ...JOB_SCHEMA, projectGuidance: ["Edited guidance."] });

		const job = await services.jobsService.prepareJob({ jobType: "nugget", nodeId: "node:permit_api" });

		assert.match(job.systemPrompt, /PROJECT:\r?\n- Edited guidance\./);
	});

	it("a job prompt file without placeholders gets nothing added", () => {
		assert.equal(buildJobSystemPrompt("Plain job prompt.", schema(), { nodeTypes: ["api"] }), "Plain job prompt.");
	});

	it("formatTypesInUse lists each type once, sorted, and says None for an empty list", () => {
		assert.equal(formatTypesInUse(schema(), { nodeTypes: ["screen", "api", "screen"] }), "Node types:\n- api: An API.\n- screen: A UI screen.\n\nRelationship types:\n- None.");
	});
});

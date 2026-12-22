// Schema property descriptors: field guidance in the extraction prompt, and optional constraint validation.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normalizeGraphPayload } from "../src/core/ingestion/graphPayload.ts";
import { validatePropertyConstraints } from "../src/core/ingestion/propertyConstraints.ts";
import { extractCustomGraph } from "../src/core/ingestion/recordSyntax.ts";
import { buildExtractionPrompt } from "../src/core/prompts/promptRegistry.ts";
import { formatFieldGuidance, formatSchemaCatalog } from "../src/core/schema/graphSchema.ts";
import { PARSER_SCHEMA as schema } from "./helpers/fakeServices.ts";

const propertyGuidanceSchema = {
	...schema,
	nodeProperties: {
		required: ["name", "label", "type"],
		optional: ["description"],
		fields: [
			{ name: "name", description: "Unique node identifier.", constraints: { pattern: "^[a-z0-9_]+$", immutable: true } },
			{ name: "label", description: "Human-readable display name." },
			{ name: "type", description: "Node taxonomy." },
			{ name: "description", description: "Optional free-text context." },
		],
	},
	relationshipProperties: {
		required: ["sourceName", "targetName", "relation"],
		optional: ["information", "description"],
		fields: [
			{ name: "sourceName", description: "Source node name.", constraints: { immutable: true } },
			{ name: "targetName", description: "Target node name.", constraints: { immutable: true } },
			{ name: "relation", description: "Relation type.", constraints: { pattern: "^[a-z_]+$", immutable: true } },
			{ name: "information", description: "Single-line contextual note." },
			{ name: "description", description: "Optional longer rationale." },
		],
	},
};

const emptyFieldsSchema = {
	...schema,
	nodeProperties: { required: ["name"], fields: [] },
	relationshipProperties: { required: ["sourceName"], fields: [] },
};

describe("field guidance", () => {
	it("renders node and relationship field sections with descriptions and constraints", () => {
		const fieldGuidance = formatFieldGuidance(propertyGuidanceSchema);
		assert.ok(fieldGuidance.includes("Node fields:"), "formatFieldGuidance should include node field section.");
		assert.ok(fieldGuidance.includes("Relationship fields:"), "formatFieldGuidance should include relationship field section.");
		assert.ok(fieldGuidance.includes("pattern: ^[a-z0-9_]+$"), "formatFieldGuidance should render pattern constraints.");
		assert.ok(fieldGuidance.includes("immutable"), "formatFieldGuidance should render immutable constraints.");
		assert.ok(fieldGuidance.includes("Unique node identifier."), "formatFieldGuidance should render property descriptions.");
	});

	it("stays out of the schema catalog, which has its own placeholder", () => {
		const schemaCatalog = formatSchemaCatalog(propertyGuidanceSchema);
		assert.ok(!schemaCatalog.includes("Node fields:"), "formatSchemaCatalog should NOT include field guidance sections.");
		assert.ok(!schemaCatalog.includes("Relationship fields:"), "formatSchemaCatalog should NOT include relationship field guidance.");
	});

	it("fills the {{FIELD_GUIDANCE}} placeholder of the extraction prompt", () => {
		const promptWithGuidance = buildExtractionPrompt("Guidance:\n{{FIELD_GUIDANCE}}\nSchema:\n{{GRAPH_SCHEMA}}\nInput:\n{{USER_INPUT}}", {
			graphSchema: propertyGuidanceSchema,
			userInput: "test input",
		});
		assert.ok(promptWithGuidance.includes("Node fields:"), "Extraction prompt via {{FIELD_GUIDANCE}} should include node field section.");
		assert.ok(promptWithGuidance.includes("Relationship fields:"), "Extraction prompt via {{FIELD_GUIDANCE}} should include relationship field section.");
		assert.ok(!promptWithGuidance.includes("Node property guidance:"), "Old section title should not appear.");
	});

	it("falls back to a fixed text when no fields are described", () => {
		assert.equal(formatFieldGuidance(emptyFieldsSchema), "No field descriptions defined in schema.", "Empty fields should produce fallback message.");
	});
});

describe("validatePropertyConstraints", () => {
	// Raw (pre-normalization) payloads, so violations on `name` are visible before toSnakeCase normalizes them.
	it("accepts a valid raw payload", () => {
		const rawValidPayload = extractCustomGraph([
			"NODE|valid_node|Valid Node|screen|A valid node.",
			"RELATION|valid_node|permit_api|uses|for testing|",
		].join("\n"));
		assert.equal(validatePropertyConstraints(rawValidPayload, propertyGuidanceSchema).violations.length, 0, "Valid raw payload should have no constraint violations.");
	});

	it("reports a name that does not match the pattern, as errors in strict mode", () => {
		const rawInvalidNamePayload = extractCustomGraph("NODE|Invalid-Name!|Invalid Name|screen|Has invalid characters.");
		const rawInvalidNameValidation = validatePropertyConstraints(rawInvalidNamePayload, propertyGuidanceSchema);
		assert.equal(rawInvalidNameValidation.violations.length, 1, "Invalid raw node name should produce a constraint violation.");
		assert.equal(rawInvalidNameValidation.violations[0].field, "name", "Violation should reference the 'name' field.");
		assert.ok(rawInvalidNameValidation.violations[0].message.includes("does not match required pattern"), "Violation message should mention pattern mismatch.");

		const strictValidation = validatePropertyConstraints(rawInvalidNamePayload, propertyGuidanceSchema, { strict: true });
		assert.equal(strictValidation.errors.length, 1, "Strict mode should return errors.");
		assert.equal(strictValidation.violations.length, 1, "Strict mode should still return violations.");
	});

	it("accepts a normalized payload with a valid name", () => {
		const normalizedValidPayload = normalizeGraphPayload(extractCustomGraph("NODE|valid_name|Valid Name|screen||"));
		assert.equal(validatePropertyConstraints(normalizedValidPayload, propertyGuidanceSchema).violations.length, 0, "Normalized payload with valid name should have no pattern violations.");
	});

	it("reports nothing when the schema declares no constraints", () => {
		const noConstraintsPayload = normalizeGraphPayload(extractCustomGraph("NODE|any_name|Any Name|screen||"));
		assert.equal(validatePropertyConstraints(noConstraintsPayload, emptyFieldsSchema).violations.length, 0, "No constraints should produce no violations.");
	});
});

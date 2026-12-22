// The pipe record syntax the model writes: parsing, escaped fields, the block markers, mutation records.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normalizeGraphPayload } from "../src/core/ingestion/graphPayload.ts";
import { extractCustomGraph, parseGraphExtraction } from "../src/core/ingestion/recordSyntax.ts";

const customGraph = [
	"NODE|booking_screen|Booking Screen|screen|Screen that captures booking details.",
	"NODE|permit_api|Permit API|api|API that verifies permit details.",
	"RELATION|booking_screen|permit_api|uses|Booking Screen uses Permit API.|Used during verification.",
].join("\n");

describe("record parsing", () => {
	it("parses node and relation records", () => {
		const customPayload = normalizeGraphPayload(extractCustomGraph(customGraph));
		assert.equal(customPayload.nodes.length, 2, "Custom graph parser failed.");
		assert.equal(customPayload.relations[0].relation, "uses", "Custom relation parser failed.");

		const switchedPayload = normalizeGraphPayload(parseGraphExtraction(customGraph));
		assert.equal(switchedPayload.nodes[0].id, "node:booking_screen", "Parser failed.");
	});

	it("parses a relation type suggestion", () => {
		const suggestionPayload = extractCustomGraph([
			"NODE|booking_screen|Booking Screen|screen|Screen that captures booking details.",
			"NODE|permit_api|Permit API|api|API that verifies permit details.",
			"RELATION|booking_screen|permit_api|validates_with|Booking Screen validates with Permit API.|Used during verification.",
			"RELATION_TYPE_SUGGESTION|validates_with|Source validates data using target.|More specific than uses.",
		].join("\n"));
		assert.equal(suggestionPayload.schemaSuggestions.relationshipTypes[0].name, "validates_with", "Custom schema suggestion parser failed.");
	});

	it("reads only the records between the block markers", () => {
		const delimitedPayload = normalizeGraphPayload(extractCustomGraph([
			"Thought process: I should identify nodes and relations before answering.",
			"NODE|outside_node|Outside Node|screen|This line must be ignored.",
			"<start#$#$>",
			"NODE|booking_screen|Booking Screen|screen|Screen that captures booking details.",
			"NODE|permit_api|Permit API|api|API that verifies permit details.",
			"RELATION|booking_screen|permit_api|uses|Booking Screen uses Permit API.|Used during verification.",
			"</end#$#$>",
			"NODE|after_node|After Node|screen|This line must also be ignored.",
		].join("\n")));
		assert.equal(delimitedPayload.nodes.length, 2, "Delimited custom parser did not isolate tagged graph records.");
		assert.equal(delimitedPayload.relations.length, 1, "Delimited custom parser failed to parse tagged relation.");
		assert.ok(!delimitedPayload.nodes.some((node) => node.name === "outside_node" || node.name === "after_node"), "Delimited custom parser consumed text outside markers.");
	});

	it("warns when a block holds no records", () => {
		const emptyCustomPayload = normalizeGraphPayload(extractCustomGraph([
			"<start#$#$>",
			"No graph mutations are needed for this input.",
			"</end#$#$>",
		].join("\n")));
		assert.equal(emptyCustomPayload.nodes.length, 0, "Empty custom extraction should not create nodes.");
		assert.equal(emptyCustomPayload.relations.length, 0, "Empty custom extraction should not create relations.");
		assert.ok(emptyCustomPayload.schemaWarnings.some((warning) => warning.includes("did not contain graph mutation records")), "Empty custom extraction should return an informative warning.");
	});

	it("warns on text without records", () => {
		const invalidPayload = extractCustomGraph("not json");
		assert.ok(invalidPayload.warnings?.some((warning) => warning.includes("did not contain graph mutation records")), "Invalid extraction did not fail.");
	});

	it("parses mutation records with their operation and review metadata", () => {
		const mutationPayload = extractCustomGraph([
			"<start#$#$>",
			"NODE_UPDATE|xyz_screen|XYZ Screen|screen|Created primarily due to a request from John Smith.||",
			"NODE_CREATE|john_smith|John Smith|person|||AMBIGUITY:full identity not confirmed",
			"RELATION_CREATE|xyz_screen|john_smith|requested_by|primary request source|||",
			"RELATION_DELETE|xyz_screen|old_owner|owned_by|CONTRADICTION:owner changed",
			"NODE_DELETE|old_owner|AMBIGUITY:old owner identity unclear",
			"NODE_TYPE_SUGGESTION|person|A human individual.|The input names a person but no approved person node type fits.",
			"RELATION_TYPE_SUGGESTION|requested_by|Source exists or changed because of a request from target.|No approved relationship type captures request origin.",
			"</end#$#$>",
		].join("\n"));
		assert.equal(mutationPayload.nodes[0].operation, "update", "Custom mutation parser failed to capture node update operation.");
		assert.equal(mutationPayload.nodes[1].metadata, "AMBIGUITY:full identity not confirmed", "Custom mutation parser failed to capture node metadata.");
		assert.equal(mutationPayload.relations[0].operation, "create", "Custom mutation parser failed to capture relation create operation.");
		assert.equal(mutationPayload.nodeDeletes[0].name, "old_owner", "Custom mutation parser failed to capture node delete.");
		assert.equal(mutationPayload.nodeDeletes[0].metadata, "AMBIGUITY:old owner identity unclear", "Custom mutation parser failed to capture node delete metadata.");
		assert.equal(mutationPayload.relationDeletes[0].relation, "owned_by", "Custom mutation parser failed to capture relation delete.");
		assert.equal(mutationPayload.relationDeletes[0].metadata, "CONTRADICTION:owner changed", "Custom mutation parser failed to capture relation delete metadata.");
	});

	it("still parses delete records without a metadata field", () => {
		const legacyDeletePayload = normalizeGraphPayload(extractCustomGraph([
			"NODE_DELETE|legacy_owner",
			"RELATION_DELETE|legacy_screen|legacy_owner|owned_by",
		].join("\n")));
		assert.equal(legacyDeletePayload.nodeDeletes[0].id, "node:legacy_owner", "Legacy node delete syntax should still parse.");
		assert.equal(legacyDeletePayload.nodeDeletes[0].metadata, "", "Legacy node delete syntax should default metadata to empty.");
		assert.equal(legacyDeletePayload.relationDeletes[0].relation, "owned_by", "Legacy relation delete syntax should still parse.");
		assert.equal(legacyDeletePayload.relationDeletes[0].metadata, "", "Legacy relation delete syntax should default metadata to empty.");
	});
});

describe("escaped fields", () => {
	it("decodes escaped newlines, pipes and backslashes", () => {
		assert.equal(extractCustomGraph("NODE_CREATE|abc|ABC|screen|Line one\\nLine two||").nodes[0].description, "Line one\nLine two", "Escaped newline decode failed.");
		assert.equal(extractCustomGraph("NODE_CREATE|abc|ABC|screen|Uses value A\\|B||").nodes[0].description, "Uses value A|B", "Escaped pipe decode failed.");
		assert.equal(extractCustomGraph("NODE_CREATE|abc|ABC|screen|Has \\\\ slash||").nodes[0].description, "Has \\ slash", "Escaped backslash decode failed.");
		assert.equal(extractCustomGraph("NODE_CREATE|abc|ABC|screen|Literal \\\\n text||").nodes[0].description, "Literal \\n text", "Escaped literal backslash-n decode failed.");
	});

	it("decodes escaped relation fields", () => {
		const escapedRelationFields = extractCustomGraph("RELATION_CREATE|abc|xyz|uses|Line one\\nLine two|Description with A\\|B||");
		assert.equal(escapedRelationFields.relations[0].information, "Line one\nLine two", "Escaped relation information decode failed.");
		assert.equal(escapedRelationFields.relations[0].description, "Description with A|B", "Escaped relation description decode failed.");
	});
});

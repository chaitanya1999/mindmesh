// normalizeGraphPayload(): ids, duplicates, schema violations and suggestions, no fallback types.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normalizeGraphPayload } from "../src/core/ingestion/graphPayload.ts";
import { extractCustomGraph } from "../src/core/ingestion/recordSyntax.ts";
import { countReviewSignals } from "../src/core/ingestion/reviewSignals.ts";
import { PARSER_SCHEMA as schema } from "./helpers/fakeServices.ts";

const suggestionRecords = [
	"NODE|booking_screen|Booking Screen|screen|Screen that captures booking details.",
	"NODE|permit_api|Permit API|api|API that verifies permit details.",
	"RELATION|booking_screen|permit_api|validates_with|Booking Screen validates with Permit API.|Used during verification.",
	"RELATION_TYPE_SUGGESTION|validates_with|Source validates data using target.|More specific than uses.",
].join("\n");

describe("normalizeGraphPayload", () => {
	it("normalizes mutation records and keeps their review metadata", () => {
		const normalizedMutationPayload = normalizeGraphPayload(extractCustomGraph([
			"<start#$#$>",
			"NODE_UPDATE|xyz_screen|XYZ Screen|screen|Created primarily due to a request from John Smith.||",
			"NODE_CREATE|john_smith|John Smith|person|||AMBIGUITY:full identity not confirmed",
			"RELATION_CREATE|xyz_screen|john_smith|requested_by|primary request source|||",
			"RELATION_DELETE|xyz_screen|old_owner|owned_by|CONTRADICTION:owner changed",
			"NODE_DELETE|old_owner|AMBIGUITY:old owner identity unclear",
			"</end#$#$>",
		].join("\n")));
		assert.equal(normalizedMutationPayload.nodes.length, 2, "Mutation normalization failed to keep node upserts.");
		assert.equal(normalizedMutationPayload.relations.length, 1, "Mutation normalization failed to keep relation upserts.");
		assert.equal(normalizedMutationPayload.nodeDeletes[0].id, "node:old_owner", "Mutation normalization failed to normalize node delete ID.");
		assert.equal(normalizedMutationPayload.nodeDeletes[0].metadata, "AMBIGUITY:old owner identity unclear", "Mutation normalization failed to keep node delete metadata.");
		assert.equal(normalizedMutationPayload.relationDeletes[0].sourceId, "node:xyz_screen", "Mutation normalization failed to normalize relation delete source.");
		assert.equal(normalizedMutationPayload.relationDeletes[0].metadata, "CONTRADICTION:owner changed", "Mutation normalization failed to keep relation delete metadata.");

		const mutationReviewSignals = countReviewSignals(normalizedMutationPayload);
		assert.equal(mutationReviewSignals.ambiguityCount, 2, "Review signal counter failed to count ambiguity metadata.");
		assert.equal(mutationReviewSignals.contradictionCount, 1, "Review signal counter failed to count contradiction metadata.");
	});

	it("keeps empty relation information", () => {
		const emptyRelationInfoPayload = normalizeGraphPayload(extractCustomGraph([
			"NODE|bob|Bob|person|",
			"NODE|alice|Alice|person|",
			"RELATION|bob|alice|manages||",
		].join("\n")));
		assert.equal(emptyRelationInfoPayload.relations[0].information, "", "Normalizer should preserve empty relation information.");
	});

	it("merges duplicate relations and keeps the useful information", () => {
		const duplicateRelationPayload = normalizeGraphPayload(extractCustomGraph([
			"NODE|bob|Bob|person|",
			"NODE|alice|Alice|person|",
			"RELATION|bob|alice|manages||",
			"RELATION|bob|alice|manages|for the ABC project|",
		].join("\n")));
		assert.equal(duplicateRelationPayload.relations.length, 1, "Normalizer should dedupe identical normalized relations.");
		assert.equal(duplicateRelationPayload.relations[0].information, "for the ABC project", "Normalizer should keep useful relation information when deduping.");
	});

	it("merges duplicate nodes and keeps the newer description", () => {
		const duplicateNodePayload = normalizeGraphPayload(extractCustomGraph([
			"NODE|xyz_screen|XYZ Screen|screen|Created primarily due to a request from John Smith.",
			"NODE|xyz_screen|XYZ Screen|screen|Revised description.",
		].join("\n")));
		assert.equal(duplicateNodePayload.nodes.length, 1, "Normalizer should dedupe identical node names.");
		assert.equal(duplicateNodePayload.nodes[0].description, "Revised description.", "Normalizer should prefer newer node description over longer existing one.");
	});

	it("keeps an unknown relation type for review and reports it as a violation", () => {
		const suggestionPayload = extractCustomGraph(suggestionRecords);
		const strictPayload = normalizeGraphPayload(suggestionPayload, { schema });
		assert.equal(strictPayload.relations[0].relation, "validates_with", "Strict schema should preserve unknown relation for review.");
		assert.equal(strictPayload.schemaWarnings.length, 1, "Strict schema warning failed.");
		assert.equal(strictPayload.schemaViolations[0]?.kind, "relationshipType", "Strict schema violation failed.");

		const suggestionReviewPayload = normalizeGraphPayload(suggestionPayload, { schema });
		assert.equal(suggestionReviewPayload.relations[0].relation, "validates_with", "Schema suggestion relation should be preserved for HITL review.");
		assert.equal(suggestionReviewPayload.schemaViolations[0]?.kind, "relationshipType", "Schema violations must still be detected for review.");
	});

	it("turns an unknown node type into a suggestion that still needs approval", () => {
		const pendingSuggestionPayload = normalizeGraphPayload({
			nodes: [{ name: "search_step", label: "Search Step", type: "journey_step" }],
			relations: [],
		}, { schema });
		assert.equal(pendingSuggestionPayload.nodes[0].type, "journey_step", "Implicit node suggestion should preserve extracted type.");
		assert.equal(pendingSuggestionPayload.schemaSuggestions.nodeTypes[0].name, "journey_step", "Implicit node suggestion was not captured.");
		assert.equal(pendingSuggestionPayload.schemaViolations[0]?.kind, "nodeType", "Implicit node suggestion must still require schema approval.");
	});
});

// Relations never create nodes, and there are no fallback types.
describe("relations and types", () => {
	it("never creates endpoint nodes for a relation", () => {
		const relationOnlyPayload = normalizeGraphPayload(extractCustomGraph("RELATION_CREATE|booking_screen|permit_api|uses||||"), { schema });
		assert.equal(relationOnlyPayload.nodes.length, 0, "A relation must not create endpoint nodes.");
		assert.ok(relationOnlyPayload.relations[0].sourceId === "node:booking_screen" && relationOnlyPayload.relations[0].targetId === "node:permit_api", "Relation endpoints should reference nodes by id.");
		assert.equal(relationOnlyPayload.schemaViolations.length, 0, "A relation with an approved type should pass schema normalization.");
	});

	it("keeps blank types blank and reports them as violations", () => {
		const untypedPayload = normalizeGraphPayload(extractCustomGraph([
			"NODE_CREATE|abc|ABC||",
			"NODE_CREATE|xyz|XYZ|screen|",
			"RELATION_CREATE|abc|xyz|||||",
		].join("\n")), { schema });
		assert.equal(untypedPayload.nodes.find((node) => node.name === "abc")?.type, "", "A blank node type must stay blank, not become a fallback.");
		assert.equal(untypedPayload.relations[0].relation, "", "A blank relation type must stay blank, not become a fallback.");
		assert.ok(untypedPayload.schemaViolations.some((violation) => violation.kind === "nodeType" && violation.message.includes("has no node type")), "A blank node type must be a schema violation.");
		assert.ok(untypedPayload.schemaViolations.some((violation) => violation.kind === "relationshipType" && violation.message.includes("has no relationship type")), "A blank relation type must be a schema violation.");
		assert.ok(untypedPayload.schemaSuggestions.nodeTypes.length === 0 && untypedPayload.schemaSuggestions.relationshipTypes.length === 0, "Blank types must not become type suggestions.");
	});
});

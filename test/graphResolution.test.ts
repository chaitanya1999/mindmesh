// resolveGraphPayload(): checks against the graph. Existing endpoints are references, missing ones are violations.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { GraphStore } from "../src/core/contracts/stores.ts";
import { normalizeGraphPayload } from "../src/core/ingestion/graphPayload.ts";
import { extractCustomGraph, formatGraphRecords } from "../src/core/ingestion/recordSyntax.ts";
import { resolveGraphPayload } from "../src/core/ingestion/graphResolution.ts";
import { countReviewSignals } from "../src/core/ingestion/reviewSignals.ts";
import { PARSER_SCHEMA as schema } from "./helpers/fakeServices.ts";

const resolverGraphStore: Pick<GraphStore, "getExistingNodeIds"> = {
	async getExistingNodeIds(ids) {
		return ids.filter((id) => id === "node:booking_screen" || id === "node:permit_api");
	},
};

describe("resolveGraphPayload", () => {
	it("accepts existing endpoints as references and never writes them", async () => {
		const relationOnlyPayload = normalizeGraphPayload(extractCustomGraph("RELATION_CREATE|booking_screen|permit_api|uses||||"), { schema });
		const referenceResolution = await resolveGraphPayload(relationOnlyPayload, resolverGraphStore);
		assert.equal(referenceResolution.graphPayload.schemaViolations.length, 0, "Existing relation endpoints should be accepted as references.");
		assert.equal(referenceResolution.graphPayload.nodes.length, 0, "Existing relation endpoints must never be written.");
		assert.equal(referenceResolution.changed, false, "A valid relation-only payload should not be rewritten.");
	});

	it("reports a relation to a missing node and flags it for review", async () => {
		const typoPayload = normalizeGraphPayload(extractCustomGraph("RELATION_CREATE|booking_scren|permit_api|uses||||"), { schema });
		const typoResolution = await resolveGraphPayload(typoPayload, resolverGraphStore);
		assert.ok(typoResolution.graphPayload.schemaViolations.some((violation) => violation.kind === "relationEndpoint" && violation.message.includes("\"booking_scren\" does not exist")), "A relation to a missing node must be a violation.");
		assert.equal(typoResolution.graphPayload.nodes.length, 0, "A relation to a missing node must not create it.");
		assert.equal(countReviewSignals(typoResolution.graphPayload).ambiguityCount, 1, "A missing endpoint should be flagged on the relation for review.");
	});

	it("reports a relation to a node the same payload deletes", async () => {
		const deletedEndpointResolution = await resolveGraphPayload(normalizeGraphPayload(extractCustomGraph([
			"NODE_DELETE|permit_api|",
			"RELATION_CREATE|booking_screen|permit_api|uses||||",
		].join("\n")), { schema }), resolverGraphStore);
		assert.ok(deletedEndpointResolution.graphPayload.schemaViolations.some((violation) => violation.message.includes("is deleted by this proposal")), "A relation to a node deleted by the same payload must be a violation.");
	});

	it("turns a create of an existing node into a flagged update", async () => {
		const existingCreateResolution = await resolveGraphPayload(normalizeGraphPayload(extractCustomGraph("NODE_CREATE|booking_screen|Booking Screen|screen|New detail.||"), { schema }), resolverGraphStore);
		assert.equal(existingCreateResolution.graphPayload.nodes[0].operation, "update", "NODE_CREATE for an existing node should be applied as an update.");
		assert.equal(existingCreateResolution.changed, true, "A converted create should mark the payload as changed.");
		assert.equal(countReviewSignals(existingCreateResolution.graphPayload).ambiguityCount, 1, "A converted create should carry an ambiguity review signal.");
		assert.ok(formatGraphRecords(existingCreateResolution.graphPayload).includes("NODE_UPDATE|booking_screen|Booking Screen|screen|New detail.||AMBIGUITY:"), "The stored proposal should show the converted update and its signal.");
	});
});

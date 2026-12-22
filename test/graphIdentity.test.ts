// Canonical ids. Relation ids are stored in Neo4j and Chroma, so the hash rule must never change.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { graphNameFromId, labelFromName, nodeIdFromReference, normalizeNodeName, relationIdFor } from "../src/core/graph/graphIdentity.ts";

describe("graph identity", () => {
	it("hashes source, relation and target into a stable relation id", () => {
		assert.equal(relationIdFor("node:booking_screen", "uses", "node:permit_api"), "rel:3bdbfa76c248");
		assert.notEqual(relationIdFor("node:permit_api", "uses", "node:booking_screen"), relationIdFor("node:booking_screen", "uses", "node:permit_api"), "direction is part of the id");
	});

	it("reads node names from ids and normalizes names", () => {
		assert.equal(graphNameFromId("node:booking_screen"), "booking_screen");
		assert.equal(graphNameFromId("booking_screen"), "booking_screen");
		assert.equal(normalizeNodeName(" node:Booking Screen "), "booking_screen");
		assert.equal(normalizeNodeName("Booking Screen"), "booking_screen");
	});

	it("turns a typed reference into a node id", () => {
		assert.equal(nodeIdFromReference("node:booking_screen"), "node:booking_screen");
		assert.equal(nodeIdFromReference("Booking Screen"), "node:booking_screen");
	});

	it("derives a label from a name", () => {
		assert.equal(labelFromName("booking_screen"), "Booking Screen");
	});
});

// ChromaVectorStore proposal listing over a fake collection: Chroma returns records unordered, so every pending
// note is sorted before the page is cut.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Collection } from "chromadb";
import { ChromaVectorStore } from "../src/adapters/chroma/chromaVectorStore.ts";
import { TEST_CHROMA_CONFIG } from "./helpers/memoryStores.ts";

const fakeHitlRecords = [
	{ id: "hitl:c", createdAt: "2026-10-03T00:00:00.000Z" },
	{ id: "hitl:a", createdAt: "2026-10-01T00:00:00.000Z" },
	{ id: "hitl:d", createdAt: "2026-10-04T00:00:00.000Z" },
	{ id: "hitl:b", createdAt: "2026-10-02T00:00:00.000Z" },
];

function listingStore(): ChromaVectorStore {
	const store = new ChromaVectorStore({ ...TEST_CHROMA_CONFIG, path: "http://localhost:1", hitlCollection: "unused" });
	// Only get() is reached; the cast stands in for the rest of a Chroma collection.
	store.getHitlCollection = async () => ({
		async get({ ids, include }: { ids?: string[]; include?: unknown } = {}) {
			const records = ids ? fakeHitlRecords.filter((record) => ids.includes(record.id)) : fakeHitlRecords;
			return {
				ids: records.map((record) => record.id),
				metadatas: records.map((record) => ({ status: "pending", createdAt: record.createdAt })),
				documents: include ? undefined : records.map((record) => `Human input:\n${record.id}\n\nLLM proposed graph mutations:\n`),
			};
		},
	}) as unknown as Collection;
	return store;
}

describe("Chroma proposal listing", () => {
	it("pages the oldest notes overall and reports the total", async () => {
		const oldestPage = await listingStore().listHitlNotePage({ limit: 2 });
		assert.equal(oldestPage.notes.map((note) => note.id).join(","), "hitl:a,hitl:b", "The HITL list should show the oldest notes overall, not the first ones Chroma returns.");
		assert.equal(oldestPage.total, 4, "The HITL list should report the total number of pending notes.");
	});

	it("returns the newest notes first with order newest", async () => {
		const newestNotes = await listingStore().listHitlNotes({ limit: 2, order: "newest" });
		assert.equal(newestNotes.map((note) => note.id).join(","), "hitl:d,hitl:c", "order: newest should return the most recent notes.");
	});

	it("returns every pending note with limit 0", async () => {
		assert.equal((await listingStore().listHitlNotes({ limit: 0 })).length, 4, "limit 0 should return every pending note.");
	});
});

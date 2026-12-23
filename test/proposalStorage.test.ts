// ProposalStorage over the real SQLite app data store (:memory:) and the real ChromaVectorStore proposal index on a
// fake Chroma client: proposals live in SQLite, the index only finds their ids.
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { SqliteAppDataStore } from "../src/adapters/sqlite/sqliteAppDataStore.ts";
import type { Proposal } from "../src/core/contracts/records.ts";
import { setScopeSettings } from "../src/core/contracts/scope.ts";
import { proposalDocument } from "../src/core/proposals/proposalDocument.ts";
import { ProposalStorage } from "../src/core/proposals/proposalStorage.ts";
import { TEST_CHROMA_CONFIG, createMemoryVectorStore, type MemoryVectorStore } from "./helpers/memoryStores.ts";

const INDEX = String(TEST_CHROMA_CONFIG.hitlCollection);

function proposal(id: string, extra: Partial<Proposal> = {}): Proposal {
	return {
		id,
		status: "pending",
		userName: "Field Lead",
		source: "test",
		userInput: `input of ${id}`,
		createdAt: "2026-10-01T00:00:00.000Z",
		llmResponse: `<start#$#$>\nNODE_CREATE|${id.replace("hitl:", "")}|X|screen|||\n</end#$#$>`,
		...extra,
	};
}

describe("ProposalStorage", () => {
	let index: MemoryVectorStore;
	let appData: SqliteAppDataStore;
	let storage: ProposalStorage;

	beforeEach(() => {
		index = createMemoryVectorStore();
		appData = new SqliteAppDataStore(":memory:");
		storage = new ProposalStorage({ appData, index });
	});

	it("saves to the app data store, then indexes the proposal document", async () => {
		const receipt = await storage.save(proposal("hitl:a", { status: "", createdAt: "" }));

		const stored = await appData.proposals.get("hitl:a");
		assert.equal(stored?.status, "pending", "a blank status is stored as pending");
		assert.ok(stored?.createdAt, "a blank createdAt is filled in");
		assert.deepEqual(index.ids(INDEX), ["hitl:a"]);
		assert.equal(receipt.document, proposalDocument(stored as Proposal));
		assert.equal(receipt.metadata.status, "pending");
	});

	it("search reads the proposals from the app data store and drops index entries with nothing behind them", async () => {
		await index.upsertProposalIndex([{ id: "hitl:stale", document: "left over from the old Chroma proposal store" }]);
		await storage.save(proposal("hitl:a"));

		const hits = await storage.search("anything", 5);

		assert.deepEqual(hits.map((hit) => hit.id), ["hitl:a"]);
		assert.equal(hits[0]?.userInput, "input of hitl:a", "the fields come from SQLite");
		assert.equal(hits[0]?.distance, 0);
	});

	it("a scope filter over-fetches so a matching proposal behind other units' proposals is still found", async () => {
		await storage.save(proposal("hitl:south", { scope: "bu:south" }));
		await storage.save(proposal("hitl:north", { scope: "bu:north" }));

		// Node scope is a process-wide switch; this file is its own process.
		setScopeSettings({ nodes: true });
		const hits = await storage.search("anything", 1, { scope: "bu:north" });

		assert.deepEqual(hits.map((hit) => hit.id), ["hitl:north"]);
	});

	it("an index failure keeps the saved proposal and reports a 503 that names the reindex command", async () => {
		index.failNext(INDEX, "upsert", "chroma down");

		await assert.rejects(storage.save(proposal("hitl:a")), (error: Error & { status?: number; code?: string; expose?: boolean }) => {
			assert.equal(error.status, 503);
			assert.equal(error.code, "PROPOSAL_INDEX_SYNC_FAILED");
			assert.equal(error.expose, true);
			assert.match(error.message, /chroma down/);
			assert.match(error.message, /kg:reindex-vectors/);
			return true;
		});
		assert.ok(await appData.proposals.get("hitl:a"), "the proposal itself was saved");
	});

	it("delete and clear remove proposals from both places", async () => {
		await storage.save(proposal("hitl:a"));
		await storage.save(proposal("hitl:b"));

		await storage.delete(["hitl:a"]);
		assert.equal(await storage.get("hitl:a"), null);
		assert.deepEqual(index.ids(INDEX), ["hitl:b"]);

		const cleared = await storage.clear();
		assert.equal(cleared.deletedProposals, 1);
		assert.deepEqual(cleared.clearedCollections, [INDEX]);
		assert.equal((await storage.list({ limit: 0 })).total, 0);
		assert.deepEqual(index.ids(INDEX), []);
	});

	it("rebuildIndex re-creates the index from the pending proposals alone", async () => {
		await storage.save(proposal("hitl:a"));
		await storage.save(proposal("hitl:b", { createdAt: "2026-10-02T00:00:00.000Z" }));
		await index.upsertProposalIndex([{ id: "hitl:stale", document: "stale" }]);

		const result = await storage.rebuildIndex();

		assert.equal(result.proposals, 2);
		assert.deepEqual(result.clearedCollections, [INDEX]);
		assert.deepEqual(index.ids(INDEX).sort(), ["hitl:a", "hitl:b"]);
	});
});

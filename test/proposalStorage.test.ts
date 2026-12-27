// ProposalStorage over the real SQLite app data store (:memory:) and the real ChromaVectorStore proposal index on a
// fake Chroma client: proposals live in SQLite, which also searches them by words; the index finds ids by meaning.
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { ChromaVectorStore, DEFAULT_PROPOSAL_COLLECTION } from "../src/adapters/chroma/chromaVectorStore.ts";
import { SqliteAppDataStore } from "../src/adapters/sqlite/sqliteAppDataStore.ts";
import type { Proposal } from "../src/core/contracts/records.ts";
import { setScopeSettings } from "../src/core/contracts/scope.ts";
import { proposalDocument } from "../src/core/proposals/proposalDocument.ts";
import { ProposalStorage } from "../src/core/proposals/proposalStorage.ts";
import { TEST_CHROMA_CONFIG, createMemoryVectorStore, type MemoryVectorStore } from "./helpers/memoryStores.ts";

const INDEX = String(TEST_CHROMA_CONFIG.proposalCollection);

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

// Runs `work` with console.warn silenced (the index warnings are expected) and returns its result.
async function quietly<Result>(work: () => Promise<Result>): Promise<Result> {
	const warn = console.warn;
	console.warn = () => {};
	try {
		return await work();
	} finally {
		console.warn = warn;
	}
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
		const receipt = await storage.create(proposal("hitl:a", { status: "", createdAt: "" }));

		const stored = await appData.proposals.get("hitl:a");
		assert.equal(stored?.status, "pending", "a blank status is stored as pending");
		assert.ok(stored?.createdAt, "a blank createdAt is filled in");
		assert.deepEqual(index.ids(INDEX), ["hitl:a"]);
		assert.equal(receipt.document, proposalDocument(stored as Proposal));
		assert.equal(receipt.metadata.status, "pending");
	});

	it("search reads the proposals from the app data store, skips index entries with nothing behind them and deletes them", async () => {
		await index.upsertProposalIndex([
			{ id: "hitl:stale1", document: "left over from the old Chroma proposal store" },
			{ id: "hitl:stale2", document: "left over from a failed index delete" },
		]);
		await storage.create(proposal("hitl:a"));

		// topK 1: the two stale entries come first in the index, so search must ask for more than topK.
		const hits = await storage.search("anything", 1);

		assert.deepEqual(hits.map((hit) => hit.id), ["hitl:a"]);
		assert.equal(hits[0]?.userInput, "input of hitl:a", "the fields come from SQLite");
		assert.equal(hits[0]?.distance, 0);
		assert.deepEqual(index.ids(INDEX), ["hitl:a"], "the stale entries are gone from the index");
	});

	it("a scope filter over-fetches so a matching proposal behind other units' proposals is still found", async () => {
		await storage.create(proposal("hitl:south", { scope: "bu:south" }));
		await storage.create(proposal("hitl:north", { scope: "bu:north" }));

		// Node scope is a process-wide switch; this file is its own process.
		setScopeSettings({ nodes: true });
		const hits = await storage.search("anything", 1, { scope: "bu:north" });

		assert.deepEqual(hits.map((hit) => hit.id), ["hitl:north"]);
	});

	it("search finds a proposal by its words when the index misses it, and says which search found what", async () => {
		await storage.create(proposal("hitl:other"));
		await storage.create(proposal("hitl:exact", { userInput: "The save returns PRM-4012." }));
		await index.deleteProposalIndex(["hitl:exact"]);

		const hits = await storage.search("PRM-4012", 5);

		assert.deepEqual(hits.map((hit) => [hit.id, hit.matchedBy, hit.distance]), [["hitl:exact", ["text"], null], ["hitl:other", ["meaning"], 0]]);
	});

	it("the search by words holds the scope filter and the limit", async () => {
		await storage.create(proposal("hitl:south", { scope: "bu:south", userInput: "numbat numbat" }));
		await storage.create(proposal("hitl:north", { scope: "bu:north", userInput: "numbat" }));
		await storage.create(proposal("hitl:north2", { scope: "bu:north", userInput: "something else" }));
		await index.clearProposalIndex();

		setScopeSettings({ nodes: true });
		assert.deepEqual((await storage.search("numbat", 5, { scope: "bu:north" })).map((hit) => hit.id), ["hitl:north"]);
		assert.equal((await storage.search("numbat something", 1)).length, 1);
	});

	it("an index failure on save keeps the proposal and returns a warning that names the reindex command", async () => {
		index.failNext(INDEX, "upsert", "chroma down");

		const receipt = await quietly(() => storage.create(proposal("hitl:a")));

		assert.match(receipt.indexWarning ?? "", /chroma down/);
		assert.match(receipt.indexWarning ?? "", /kg:reindex-vectors/);
		assert.ok(await appData.proposals.get("hitl:a"), "the proposal was saved once; a retry is not needed");
		index.clearFailures();
		const rebuilt = await storage.rebuildIndex();
		assert.equal(rebuilt.proposals, 1);
		assert.deepEqual(index.ids(INDEX), ["hitl:a"], "reindex adds the missing entry");
	});

	it("an index failure on delete still deletes the proposal; search later removes the entry", async () => {
		await storage.create(proposal("hitl:a"));
		index.failNext(INDEX, "delete", "chroma down");

		await quietly(() => storage.delete(["hitl:a"]));

		assert.equal(await storage.get("hitl:a"), null, "the review decision is kept");
		assert.deepEqual(index.ids(INDEX), ["hitl:a"], "the entry is left behind");
		index.clearFailures();
		assert.deepEqual(await storage.search("anything", 5), []);
		assert.deepEqual(index.ids(INDEX), [], "search deleted it");
	});

	it("clearIndex (admin wipe of the proposal index) reports an index failure as PROPOSAL_INDEX_SYNC_FAILED", async () => {
		index.clearProposalIndex = async () => {
			throw new Error("chroma down");
		};
		await assert.rejects(storage.clearIndex(), (error: Error & { status?: number; code?: string; expose?: boolean }) => {
			assert.equal(error.status, 503);
			assert.equal(error.code, "PROPOSAL_INDEX_SYNC_FAILED");
			assert.equal(error.expose, true);
			assert.match(error.message, /chroma down/);
			return true;
		});
	});

	it("update saves a change to a pending proposal and re-indexes it; 409 when it is no longer pending", async () => {
		await storage.create(proposal("hitl:a"));
		const stored = await storage.get("hitl:a") as Proposal;
		await storage.update({ ...stored, reviewerNotes: "check the permit API" });
		assert.equal((await storage.get("hitl:a"))?.reviewerNotes, "check the permit API");

		await storage.delete(["hitl:a"]);
		await assert.rejects(storage.update({ ...stored, reviewerNotes: "late" }), (error: Error & { status?: number; code?: string; expose?: boolean }) => {
			assert.equal(error.status, 409);
			assert.equal(error.code, "PROPOSAL_NOT_PENDING");
			assert.equal(error.expose, true);
			assert.match(error.message, /no longer pending/);
			return true;
		});
		assert.equal(await storage.get("hitl:a"), null, "the decided proposal is not recreated");
		assert.deepEqual(index.ids(INDEX), [], "nor its index entry");
	});

	it("importMany stores all proposals in one go and indexes them in batches of 100", async () => {
		const batchSizes: number[] = [];
		const upsert = index.upsertProposalIndex.bind(index);
		index.upsertProposalIndex = async (entries) => {
			batchSizes.push(entries.length);
			await upsert(entries);
		};
		const many = Array.from({ length: 150 }, (_, number) => proposal(`hitl:p${String(number).padStart(3, "0")}`));

		assert.deepEqual(await storage.importMany(many), { imported: 150 });
		assert.deepEqual(batchSizes, [100, 50]);
		assert.equal((await storage.list({ limit: 0 })).total, 150);
	});

	it("importMany keeps the proposals when indexing fails, and stores none when one of them fails", async () => {
		index.failNext(INDEX, "upsert", "chroma down");
		const result = await quietly(() => storage.importMany([proposal("hitl:a"), proposal("hitl:b")]));
		assert.equal(result.imported, 2);
		assert.match(result.indexWarning ?? "", /chroma down/);
		index.clearFailures();

		await assert.rejects(storage.importMany([proposal("hitl:c"), proposal("hitl:a")]));
		assert.equal(await storage.get("hitl:c"), null);
		assert.equal((await storage.list({ limit: 0 })).total, 2);
	});

	it("delete and clear remove proposals from both places", async () => {
		await storage.create(proposal("hitl:a"));
		await storage.create(proposal("hitl:b"));

		await storage.delete(["hitl:a"]);
		assert.equal(await storage.get("hitl:a"), null);
		assert.deepEqual(index.ids(INDEX), ["hitl:b"]);

		const cleared = await storage.clear();
		assert.equal(cleared.deletedProposals, 1);
		assert.deepEqual(cleared.clearedCollections, [INDEX]);
		assert.equal((await storage.list({ limit: 0 })).total, 0);
		assert.deepEqual(index.ids(INDEX), []);
	});

	it("rebuildIndex writes the index in batches of 100", async () => {
		for (let number = 0; number < 250; number += 1) {
			await appData.proposals.create(proposal(`hitl:p${String(number).padStart(3, "0")}`));
		}
		const batchSizes: number[] = [];
		const upsert = index.upsertProposalIndex.bind(index);
		index.upsertProposalIndex = async (entries) => {
			batchSizes.push(entries.length);
			await upsert(entries);
		};

		assert.equal((await storage.rebuildIndex()).proposals, 250);
		assert.deepEqual(batchSizes, [100, 100, 50]);
		assert.equal(index.ids(INDEX).length, 250);
	});

	it("rebuildIndex without fresh keeps the index and only writes", async () => {
		await appData.proposals.create(proposal("hitl:a"));
		await index.upsertProposalIndex([{ id: "hitl:stale", document: "stale" }]);

		const result = await storage.rebuildIndex({ fresh: false });

		assert.deepEqual(result.clearedCollections, []);
		assert.deepEqual(index.ids(INDEX).sort(), ["hitl:a", "hitl:stale"]);
	});

	it("rebuildIndex re-creates the index from the pending proposals alone", async () => {
		await storage.create(proposal("hitl:a"));
		await storage.create(proposal("hitl:b", { createdAt: "2026-10-02T00:00:00.000Z" }));
		await index.upsertProposalIndex([{ id: "hitl:stale", document: "stale" }]);

		const result = await storage.rebuildIndex();

		assert.equal(result.proposals, 2);
		assert.deepEqual(result.clearedCollections, [INDEX]);
		assert.deepEqual(index.ids(INDEX).sort(), ["hitl:a", "hitl:b"]);
	});
});

describe("proposal index collection name", () => {
	it("is kg_proposals unless vector.chroma.proposalCollection names another", () => {
		const { proposalCollection: _unused, ...withoutName } = TEST_CHROMA_CONFIG;
		const unnamed = new ChromaVectorStore(withoutName);
		assert.equal(DEFAULT_PROPOSAL_COLLECTION, "kg_proposals");
		assert.equal(unnamed.proposalCollectionName(), "kg_proposals");
		assert.equal(unnamed.collectionRole("kg_proposals"), "proposals");
		assert.equal(unnamed.collectionRole("fleeting_notes_hitl"), "other", "the old name is no longer the proposal index");
		assert.equal(new ChromaVectorStore(TEST_CHROMA_CONFIG).proposalCollectionName(), TEST_CHROMA_CONFIG.proposalCollection);
	});
});

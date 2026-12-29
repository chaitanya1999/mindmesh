// The SQLite app data store, called directly: migrations, the proposals area, and the file it keeps. Runs the real
// SQL on an in-memory database (":memory:"), plus a temporary file where the file itself matters.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, it } from "node:test";
import { MIGRATIONS, migrate } from "../src/adapters/sqlite/migrations.ts";
import { createAppDataStore } from "../src/adapters/sqlite/providerFactory.ts";
import { SqliteAppDataStore } from "../src/adapters/sqlite/sqliteAppDataStore.ts";
import type { MindMeshConfig } from "../src/core/contracts/config.ts";
import { searchWords } from "../src/shared/searchWords.ts";
import type { Proposal } from "../src/core/contracts/records.ts";

function proposal(id: string, createdAt: string, fields: Partial<Proposal> = {}): Proposal {
	return { id, status: "pending", userName: "author", userInput: `input of ${id}`, llmResponse: `NODE_CREATE|${id}|X|screen|||`, createdAt, ...fields };
}

function version(db: DatabaseSync): number {
	return Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
}

describe("app data store: proposals", () => {
	let store: SqliteAppDataStore;
	beforeEach(() => {
		store = new SqliteAppDataStore(":memory:");
	});
	afterEach(async () => {
		await store.close();
	});

	it("keeps every field of a proposal", async () => {
		const full: Proposal = {
			id: "hitl:a:1",
			status: "pending",
			userName: "author",
			source: "mcp",
			scope: "bu:roofing",
			createdAt: "2026-12-23T10:00:00.000Z",
			userInput: "The booking screen calls the permit API.\nSecond line.",
			llmResponse: "NODE_CREATE|booking_screen|Booking Screen|screen|Line one\\nline two||",
			reviewerNotes: "check the API name",
			regenerated: true,
			regeneratedAt: "2026-12-23T11:00:00.000Z",
			regeneratedBy: "reviewer",
			regenerationOrigin: "web",
			nodeCount: 2,
			relationCount: 1,
			nodeDeleteCount: 3,
			relationDeleteCount: 4,
			schemaSuggestionCount: 5,
			ambiguityCount: 6,
			contradictionCount: 7,
		};
		await store.proposals.create(full);
		assert.deepEqual(await store.proposals.get(full.id), full);
		assert.equal(await store.proposals.get("hitl:missing"), null);
	});

	it("textSearch finds pending proposals by any word of their input or records, best first", async () => {
		await store.proposals.createMany([
			proposal("a", "2026-01-01", { userInput: "The permit check returns PRM-4012.", llmResponse: "NODE_CREATE|apex_account_helper|AccountHelper|screen|||" }),
			proposal("b", "2026-01-02", { userInput: "The permit screen. The permit form. The permit.", llmResponse: "" }),
			proposal("c", "2026-01-03", { userInput: "The permit check returns PRM-4012.", status: "approved" }),
		]);
		const { proposals } = store;
		assert.deepEqual(await proposals.textSearch(["4012"], 5), ["a"], "approved proposals are left out");
		assert.deepEqual(await proposals.textSearch(["apex_account_helper"], 5), ["a"]);
		assert.deepEqual(await proposals.textSearch(["account"], 5), ["a"]);
		assert.deepEqual(await proposals.textSearch(["apex_account"], 5), [], "a name is one word next to its parts");
		assert.deepEqual(await proposals.textSearch(["permit"], 5), ["b", "a"]);
		assert.deepEqual(await proposals.textSearch(["permit"], 1), ["b"]);
		assert.deepEqual(await proposals.textSearch(["missing"], 5), []);
		assert.deepEqual(await proposals.textSearch([], 5), []);
	});

	it("textSearch splits names like the graph does, and reads escaped line breaks", async () => {
		await store.proposals.createMany([
			proposal("camel", "2026-01-01", { userInput: "AccountHelper checks it.", llmResponse: "" }),
			proposal("escaped", "2026-01-02", { userInput: "", llmResponse: "NODE_CREATE|x|X|screen|First line.\\npermit rules\\tnumbat \\| C:\\\\new||" }),
		]);
		const { proposals } = store;
		assert.deepEqual(await proposals.textSearch(searchWords("account helper"), 5), ["camel"]);
		assert.deepEqual(await proposals.textSearch(["permit"], 5), ["escaped"], "not npermit");
		assert.deepEqual(await proposals.textSearch(["numbat"], 5), ["escaped"]);
		assert.deepEqual(await proposals.textSearch(["new"], 5), ["escaped"], "an escaped backslash before an n is no line break");
	});

	it("textSearch takes any characters and thousands of words", async () => {
		await store.proposals.create(proposal("a", "2026-01-01", { userInput: "needle" }));
		for (const word of ["what's", "\"", "a\"b", "NEAR(", "*", "^", "-x", "user_input:needle", "AND"]) {
			await store.proposals.textSearch([word], 5);
		}
		const words = [...Array.from({ length: 10000 }, (_, index) => `word${index}`), "needle"];
		assert.deepEqual(await store.proposals.textSearch(words, 5), ["a"]);
	});

	it("textSearch follows every change, and a rolled back batch leaves no trace", async () => {
		const { proposals } = store;
		await proposals.create(proposal("a", "2026-01-01", { userInput: "first" }));
		assert.equal(await proposals.update(proposal("a", "2026-01-01", { userInput: "second" })), true);
		assert.equal(await proposals.update(proposal("gone", "2026-01-01", { userInput: "unsaved" })), false);
		assert.deepEqual(await proposals.textSearch(["unsaved"], 5), []);
		assert.equal(Number((store.db.prepare("SELECT COUNT(*) AS n FROM proposal_words").get() as { n: number }).n), 1, "one index row, none left by the refused update");
		assert.deepEqual([await proposals.textSearch(["first"], 5), await proposals.textSearch(["second"], 5)], [[], ["a"]]);

		await assert.rejects(proposals.createMany([proposal("b", "2026-01-02", { userInput: "third" }), proposal("a", "2026-01-02")]));
		assert.deepEqual(await proposals.textSearch(["third"], 5), []);

		await proposals.delete(["a"]);
		assert.deepEqual(await proposals.textSearch(["second"], 5), []);
		await proposals.createMany([proposal("c", "2026-01-03", { userInput: "fourth" }), proposal("d", "2026-01-03", { userInput: "fourth" })]);
		assert.equal(await proposals.clear(), 2, "the count is that of the proposals, not of the index rows");
		assert.deepEqual(await proposals.textSearch(["fourth"], 5), []);
	});

	it("the word index is brought up to date at every start, so what was written without it is found", async () => {
		const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mindmesh-words-")), "mindmesh.db");
		const warn = console.warn;
		console.warn = () => {};
		try {
			const on = new SqliteAppDataStore(file);
			await on.proposals.createMany([proposal("changed", "2026-01-01", { userInput: "before" }), proposal("removed", "2026-01-02", { userInput: "before" }), proposal("same", "2026-01-02", { userInput: "unchanged" })]);
			const rowOf = (store: SqliteAppDataStore) => store.db.prepare("SELECT rowid FROM proposal_words WHERE proposal_id = 'same'").get()?.rowid;
			const untouched = rowOf(on);
			await on.close();

			const off = new SqliteAppDataStore(file, { textSearch: false });
			await off.proposals.update(proposal("changed", "2026-01-01", { userInput: "after" }));
			await off.proposals.delete(["removed"]);
			await off.proposals.create(proposal("added", "2026-01-03", { userInput: "after" }));
			assert.deepEqual(await off.proposals.textSearch(["after"], 5), [], "switched off, it finds nothing");
			await off.close();

			const again = new SqliteAppDataStore(file);
			assert.deepEqual((await again.proposals.textSearch(["after"], 5)).sort(), ["added", "changed"]);
			assert.deepEqual(await again.proposals.textSearch(["before"], 5), []);
			assert.deepEqual(await again.proposals.textSearch(["unchanged"], 5), ["same"]);
			assert.equal(rowOf(again), untouched, "an unchanged proposal is not indexed again");
			await again.close();
		} finally {
			console.warn = warn;
			fs.rmSync(path.dirname(file), { recursive: true, force: true });
		}
	});

	it("switched off, it creates no FTS5 table (a Node build may not have FTS5)", async () => {
		const off = new SqliteAppDataStore(":memory:", { textSearch: false });
		await off.proposals.create(proposal("a", "2026-01-01"));
		assert.equal(await off.proposals.clear(), 1);
		assert.deepEqual(off.db.prepare("SELECT name FROM sqlite_master WHERE sql LIKE '%fts5%'").all(), []);
		await off.close();
	});

	it("fills the defaults a proposal leaves out", async () => {
		await store.proposals.create({ id: "hitl:bare" } as Proposal);
		const stored = await store.proposals.get("hitl:bare");
		assert.equal(stored?.status, "pending");
		assert.equal(stored?.regenerated, false);
		assert.equal(stored?.nodeCount, 0);
		assert.ok(Date.parse(stored?.createdAt ?? "") > 0, "a missing createdAt becomes the save time");
		await assert.rejects(store.proposals.create({} as Proposal), /needs an id/);
	});

	it("create refuses an id that exists", async () => {
		await store.proposals.create(proposal("hitl:a", "2026-01-01T00:00:00.000Z"));
		await assert.rejects(store.proposals.create(proposal("hitl:a", "2026-01-01T00:00:00.000Z", { llmResponse: "other" })), /UNIQUE|constraint/i);
		assert.equal((await store.proposals.get("hitl:a"))?.llmResponse, "NODE_CREATE|hitl:a|X|screen|||");
	});

	it("update changes a pending proposal, and nothing when there is no pending proposal with that id", async () => {
		await store.proposals.create(proposal("hitl:a", "2026-01-01T00:00:00.000Z"));
		assert.equal(await store.proposals.update(proposal("hitl:a", "2026-01-01T00:00:00.000Z", { reviewerNotes: "updated", llmResponse: "new text" })), true);
		const { notes, total } = await store.proposals.list();
		assert.equal(total, 1);
		assert.equal(notes[0]?.reviewerNotes, "updated");
		assert.equal(notes[0]?.llmResponse, "new text");

		assert.equal(await store.proposals.update(proposal("hitl:missing", "2026-01-01T00:00:00.000Z")), false, "a deleted (approved or rejected) proposal is not recreated");
		assert.equal(await store.proposals.get("hitl:missing"), null);

		await store.proposals.create(proposal("hitl:done", "2026-01-01T00:00:00.000Z", { status: "approved" }));
		assert.equal(await store.proposals.update(proposal("hitl:done", "2026-01-01T00:00:00.000Z", { reviewerNotes: "late" })), false, "only a pending proposal changes");
		assert.equal((await store.proposals.get("hitl:done"))?.reviewerNotes, "");
	});

	it("createMany stores all proposals, or none when one fails", async () => {
		await store.proposals.createMany([proposal("hitl:a", "2026-01-01T00:00:00.000Z"), proposal("hitl:b", "2026-01-02T00:00:00.000Z")]);
		assert.equal((await store.proposals.list()).total, 2);
		await store.proposals.createMany([]);

		await assert.rejects(store.proposals.createMany([proposal("hitl:c", "2026-01-03T00:00:00.000Z"), proposal("hitl:a", "2026-01-01T00:00:00.000Z")]));
		assert.equal(await store.proposals.get("hitl:c"), null, "the proposal before the failing one is rolled back");
		assert.equal((await store.proposals.list()).total, 2);
		await store.proposals.create(proposal("hitl:d", "2026-01-04T00:00:00.000Z"));
		assert.equal((await store.proposals.list()).total, 3, "the connection works after the rollback");
	});

	it("lists by createdAt then id, pages, and counts every match", async () => {
		await store.proposals.create(proposal("hitl:c", "2026-01-02T00:00:00.000Z"));
		await store.proposals.create(proposal("hitl:b", "2026-01-01T00:00:00.000Z"));
		await store.proposals.create(proposal("hitl:a", "2026-01-02T00:00:00.000Z"));
		await store.proposals.create(proposal("hitl:d", "2026-01-03T00:00:00.000Z"));
		const ids = (notes: Proposal[]) => notes.map((note) => note.id);

		assert.deepEqual(ids((await store.proposals.list({ limit: 0 })).notes), ["hitl:b", "hitl:a", "hitl:c", "hitl:d"]);
		assert.deepEqual(ids((await store.proposals.list({ limit: 0, order: "newest" })).notes), ["hitl:d", "hitl:c", "hitl:a", "hitl:b"]);
		const page = await store.proposals.list({ limit: 2, offset: 1 });
		assert.deepEqual(ids(page.notes), ["hitl:a", "hitl:c"]);
		assert.equal(page.total, 4);
		assert.equal((await store.proposals.list()).notes.length, 4, "the default limit covers small lists");
	});

	it("filters by status; an empty status lists every status", async () => {
		await store.proposals.create(proposal("hitl:p", "2026-01-01T00:00:00.000Z"));
		await store.proposals.create(proposal("hitl:x", "2026-01-02T00:00:00.000Z", { status: "other" }));
		assert.deepEqual((await store.proposals.list()).notes.map((note) => note.id), ["hitl:p"]);
		assert.equal((await store.proposals.list({ status: "" })).total, 2);
	});

	it("reads several proposals in the order asked, leaving out missing ids", async () => {
		await store.proposals.create(proposal("hitl:a", "2026-01-01T00:00:00.000Z"));
		await store.proposals.create(proposal("hitl:b", "2026-01-02T00:00:00.000Z"));
		assert.deepEqual((await store.proposals.getMany(["hitl:b", "hitl:gone", "hitl:a"])).map((note) => note.id), ["hitl:b", "hitl:a"]);
		assert.deepEqual(await store.proposals.getMany([]), []);
	});

	it("deletes the given proposals, and clears all of them with a count", async () => {
		for (const id of ["hitl:a", "hitl:b", "hitl:c"]) {
			await store.proposals.create(proposal(id, "2026-01-01T00:00:00.000Z"));
		}
		await store.proposals.delete(["hitl:a", "hitl:missing"]);
		await store.proposals.delete([]);
		assert.equal((await store.proposals.list()).total, 2);
		assert.equal(await store.proposals.clear(), 2);
		assert.equal((await store.proposals.list()).total, 0);
		assert.equal(await store.proposals.clear(), 0);
	});
});

describe("app data store: migrations", () => {
	it("brings a new database to the latest version", () => {
		const db = new DatabaseSync(":memory:");
		assert.equal(migrate(db, MIGRATIONS), MIGRATIONS.length);
		assert.equal(version(db), MIGRATIONS.length);
		assert.equal(migrate(db, MIGRATIONS), MIGRATIONS.length, "running it again changes nothing");
	});

	it("applies only the steps an older database lacks, keeping its data", () => {
		const db = new DatabaseSync(":memory:");
		const steps = ["CREATE TABLE items (id TEXT PRIMARY KEY)", "ALTER TABLE items ADD COLUMN label TEXT NOT NULL DEFAULT ''"];
		migrate(db, steps.slice(0, 1));
		db.prepare("INSERT INTO items (id) VALUES ('kept')").run();
		assert.equal(migrate(db, steps), 2);
		assert.deepEqual({ ...db.prepare("SELECT id, label FROM items").get() }, { id: "kept", label: "" });
	});

	it("rolls back a failing step and refuses a database newer than the code", () => {
		const db = new DatabaseSync(":memory:");
		assert.throws(() => migrate(db, ["CREATE TABLE ok (id TEXT)", "NOT SQL"]));
		assert.equal(version(db), 0);
		assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name = 'ok'").get(), undefined, "the first step is rolled back too");

		migrate(db, ["CREATE TABLE a (id TEXT)", "CREATE TABLE b (id TEXT)"]);
		assert.throws(() => migrate(db, ["CREATE TABLE a (id TEXT)"]), /newer than this MindMesh knows/);
	});
});

describe("app data store: the file", () => {
	let directory: string;
	let warnings: string[];
	const warn = console.warn;
	beforeEach(() => {
		directory = fs.mkdtempSync(path.join(os.tmpdir(), "mindmesh-appdata-"));
		warnings = [];
		console.warn = (message: unknown) => {
			warnings.push(String(message));
		};
	});
	afterEach(() => {
		console.warn = warn;
		fs.rmSync(directory, { recursive: true, force: true });
	});

	it("says when it creates a new database file, and not when it opens an existing one", async () => {
		const file = path.join(directory, "mindmesh.db");
		await new SqliteAppDataStore(file).close();
		await new SqliteAppDataStore(file).close();
		await new SqliteAppDataStore(":memory:").close();
		assert.equal(warnings.length, 1);
		assert.match(warnings[0] ?? "", /Created a new app data store at .*mindmesh\.db/);
		assert.ok((warnings[0] ?? "").includes(path.resolve(file)), "names the full path");
	});

	it("creates missing folders, uses WAL, and keeps proposals across a reopen", async () => {
		const file = path.join(directory, "nested", "appdata", "mindmesh.db");
		const first = new SqliteAppDataStore(file);
		assert.equal((first.db.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode, "wal");
		await first.proposals.create(proposal("hitl:kept", "2026-01-01T00:00:00.000Z"));
		await first.close();
		await first.close();

		const second = new SqliteAppDataStore(file);
		assert.equal((await second.proposals.get("hitl:kept"))?.userInput, "input of hitl:kept");
		await second.verifyConnectivity();
		await second.close();
	});

	it("is created from the config, which must name a provider and a path", async () => {
		const config = (appData: unknown) => ({ appData }) as MindMeshConfig;
		const options = { baseDir: os.tmpdir() };
		const store = await createAppDataStore(config({ provider: "sqlite", sqlite: { path: ":memory:" } }), options);
		assert.equal((await store.proposals.list()).total, 0);
		assert.equal((store as SqliteAppDataStore).proposals.hasWordIndex, true);
		await store.close();
		const wordsOff = await createAppDataStore({ appData: { provider: "sqlite", sqlite: { path: ":memory:" } }, search: { bm25: false } } as MindMeshConfig, options);
		assert.equal((wordsOff as SqliteAppDataStore).proposals.hasWordIndex, false);
		await wordsOff.close();
		await assert.rejects(createAppDataStore(config(undefined), options), /Missing appData settings/);
		await assert.rejects(createAppDataStore(config({ provider: "postgres" }), options), /Unsupported app data provider: postgres/);
		await assert.rejects(createAppDataStore(config({ provider: "sqlite" }), options), /Missing appData.sqlite.path/);
	});

	it("resolves a relative path against the base folder, not the working directory", async () => {
		const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "mindmesh-base-"));
		try {
			const store = await createAppDataStore({ appData: { provider: "sqlite", sqlite: { path: "data/appdata/test.db" } } } as MindMeshConfig, { baseDir });
			await store.close();
			assert.ok(fs.existsSync(path.join(baseDir, "data", "appdata", "test.db")), "created under the base folder");
			assert.ok(!fs.existsSync(path.join(process.cwd(), "data", "appdata", "test.db")), "not under the working directory");
		} finally {
			fs.rmSync(baseDir, { recursive: true, force: true });
		}
	});
});

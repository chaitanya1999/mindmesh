// The SQLite graph store: the rules every graph store follows, and what only a store in a file has.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, beforeEach, describe, it } from "node:test";
import { createGraphStore } from "../src/adapters/graph/providerFactory.ts";
import { SqliteGraphStore } from "../src/adapters/sqlite/sqliteGraphStore.ts";
import type { MindMeshConfig } from "../src/core/contracts/config.ts";
import type { GraphPayload } from "../src/core/contracts/records.ts";
import { graphStoreContract } from "./helpers/graphStoreContract.ts";
import { node, relation } from "./helpers/testServices.ts";

graphStoreContract("SQLite", async () => new SqliteGraphStore(":memory:"));

const payload = (fields: Partial<GraphPayload>): GraphPayload => ({ nodes: [], relations: [], nodeDeletes: [], relationDeletes: [], ...fields });
const names = (items: { name: string }[]): string[] => items.map(({ name }) => name);

describe("SQLite graph store: whole graph", () => {
	it("restores a backup exactly, timestamps included, or nothing at all", async () => {
		const store = new SqliteGraphStore(":memory:");
		const stamps = { createdAt: "2025-01-01T00:00:00.000Z", updatedAt: "2025-02-01T00:00:00.000Z" };
		const nodes = [{ ...node("a", "screen", "A", "zzquill"), ...stamps, scope: ["bu:roofing"] }, { ...node("b", "api"), ...stamps }];
		const relations = [{ ...relation("a", "uses", "b", "nightly"), ...stamps }];

		await assert.rejects(store.restoreGraph({ nodes, relations: [...relations, relation("a", "uses", "missing")] }), /Only 1 of 2 relations/);
		assert.deepEqual(await store.listIds(), { nodeIds: [], relationIds: [] });

		assert.deepEqual(await store.restoreGraph({ nodes, relations }), { nodes, relations });
		const snapshot = await store.getGraphSnapshot();
		assert.deepEqual(snapshot, { nodes, relations });
		assert.deepEqual(names(await store.textSearchNodes(["zzquill"], 5)), ["a"]);

		assert.deepEqual(await store.deleteAllKnowledge(), { deletedNodes: 2, deletedRelations: 1 });
		assert.deepEqual(await store.getGraphSnapshot(), { nodes: [], relations: [] });
		assert.deepEqual(await store.textSearchNodes(["zzquill"], 5), []);
		assert.equal(await store.getRandomNode(), null);
		await store.close();
	});

	it("keeps no words of deleted records, which would skew the scores of the others", async () => {
		const store = new SqliteGraphStore(":memory:");
		const rows = (table: string) => (store.db.prepare(`SELECT count(*) AS count FROM ${table}`).get() as { count: number }).count;
		await store.applyGraph(payload({ nodes: [node("a", "screen"), node("b", "api"), node("c", "api")], relations: [relation("a", "uses", "b"), relation("b", "uses", "c"), relation("a", "uses", "c")] }));
		assert.deepEqual([rows("node_words"), rows("relation_words")], [3, 3]);
		await store.deleteNode("node:a");
		assert.deepEqual([rows("node_words"), rows("relation_words")], [2, 1]);
		await store.deleteRelation(relation("b", "uses", "c").id);
		assert.deepEqual([rows("node_words"), rows("relation_words")], [2, 0]);
		await store.close();
	});

	it("reports its version and file, and its smoke test leaves nothing behind", async () => {
		const store = new SqliteGraphStore(":memory:");
		await store.smokeTest();
		assert.deepEqual(await store.listIds(), { nodeIds: [], relationIds: [] });
		const info = await store.getDatabaseInfo();
		assert.equal(info.name, "SQLite");
		assert.match(String(info.version), /^3\./);
		assert.equal(info.database, ":memory:");
		assert.ok(info.indexes!.some(({ name }) => name === "node_words"));
		await store.close();
	});
});

describe("SQLite graph store: the file", () => {
	let directory = "";
	let filePath = "";
	const open = (options?: { textSearch?: boolean }) => new SqliteGraphStore(filePath, options);

	before(() => {
		directory = fs.mkdtempSync(path.join(os.tmpdir(), "mindmesh-graph-"));
	});
	beforeEach((context) => {
		filePath = path.join(directory, `${context.name.replace(/\W+/g, "_")}`, "graph.db");
	});
	after(() => {
		fs.rmSync(directory, { recursive: true, force: true });
	});

	it("creates the folder and keeps the graph when it is closed and opened again", async () => {
		const first = open();
		await first.applyGraph(payload({ nodes: [node("a", "screen", "A", "zzquill"), node("b", "api")], relations: [relation("a", "uses", "b")] }));
		const stored = await first.getGraphSnapshot();
		await first.close();
		await first.close();
		const second = open();
		assert.deepEqual(await second.getGraphSnapshot(), stored);
		assert.deepEqual(names(await second.textSearchNodes(["zzquill"], 5)), ["a"]);
		await second.close();
	});

	it("shows one process what the other wrote", async () => {
		const [web, mcp] = [open(), open()];
		await web.applyGraph(payload({ nodes: [node("a", "screen", "A", "zzquill")] }));
		assert.deepEqual(names(await mcp.textSearchNodes(["zzquill"], 5)), ["a"]);
		await mcp.applyGraph(payload({ nodes: [node("b", "api")], relations: [relation("a", "uses", "b")] }));
		assert.deepEqual(names((await web.expandFromNodes(["node:a"], 1)).nodes), ["a", "b"]);
		await web.close();
		await mcp.close();
	});

	it("works without the search by words, and indexes what was written meanwhile once it is on", async () => {
		const without = open({ textSearch: false });
		const tables = without.db.prepare("SELECT name FROM sqlite_master WHERE name LIKE '%words%'").all();
		assert.deepEqual(tables, [], "no FTS5 table, so it runs on a Node build without FTS5");
		await without.applyGraph(payload({ nodes: [node("a", "screen", "A", "zzquill"), node("b", "api")], relations: [relation("a", "uses", "b", "zzquill")] }));
		assert.deepEqual(await without.textSearchNodes(["zzquill"], 5), []);
		assert.deepEqual(await without.textSearchRelations(["zzquill"], 5), []);
		assert.deepEqual(names(await without.searchNodes("zzquill")), ["a"], "the search box does not need it");
		await without.close();

		const withWords = open();
		assert.deepEqual(names(await withWords.textSearchNodes(["zzquill"], 5)), ["a"]);
		assert.equal((await withWords.textSearchRelations(["zzquill"], 5)).length, 1);
		await withWords.close();

		const again = open({ textSearch: false });
		await again.applyGraph(payload({ nodes: [node("a", "screen", "A", "zzother")], nodeDeletes: [{ id: "node:b" }] as GraphPayload["nodeDeletes"] }));
		await again.close();
		const back = open();
		assert.deepEqual(names(await back.textSearchNodes(["zzquill"], 5)), []);
		assert.deepEqual(names(await back.textSearchNodes(["zzother"], 5)), ["a"]);
		assert.deepEqual(await back.textSearchRelations(["zzquill"], 5), []);
		await back.close();
	});

	it("refuses a file from a newer MindMesh", async () => {
		await open().close();
		const db = new DatabaseSync(filePath);
		db.exec("PRAGMA user_version = 99");
		db.close();
		assert.throws(open, /version 99, newer than this MindMesh knows/);
	});
});

describe("graph store setting", () => {
	const config = (graph: object, appDataPath = "data/appdata/mindmesh.db"): MindMeshConfig => (
		{ graph, appData: { provider: "sqlite", sqlite: { path: appDataPath } } } as unknown as MindMeshConfig
	);

	it("opens a relative path from the repository root", async () => {
		const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "mindmesh-graph-"));
		const store = await createGraphStore(config({ provider: "sqlite", sqlite: { path: "data/graph/graph.db" } }), { baseDir });
		await store.close();
		assert.ok(fs.existsSync(path.join(baseDir, "data", "graph", "graph.db")));
		fs.rmSync(baseDir, { recursive: true, force: true });
	});

	it("says what is wrong with it", async () => {
		const create = (graph: object, appDataPath?: string) => createGraphStore(config(graph, appDataPath), { baseDir: os.tmpdir() });
		await assert.rejects(create({ provider: "sqlite" }), /Missing graph\.sqlite\.path/);
		await assert.rejects(create({ provider: "sqlite", sqlite: { path: "x/../same.db" } }, "same.db"), /name the same file/);
		await assert.rejects(create({ provider: "neo4j" }), /Missing graph\.neo4j/);
		await assert.rejects(create({ provider: "oracle" }), /Unsupported graph provider: oracle/);
	});
});

// Ingestion context settings: ingestion.contextTopK / contextDepth win; when they are not configured, ingestion
// uses rag.topK / rag.depth; with neither, the defaults 15 and 1. The admin runtime summary shows the same values.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createMindMesh } from "../src/bootstrap/createMindMesh.ts";
import type { MindMeshConfig } from "../src/core/contracts/config.ts";
import { describeRuntime } from "../src/core/config.ts";
import type { Prompts } from "../src/core/prompts/promptRegistry.ts";
import { SqliteAppDataStore } from "../src/adapters/sqlite/sqliteAppDataStore.ts";
import { MemoryGraphStore, createMemoryVectorStore } from "./helpers/memoryStores.ts";

async function contextSettings(settings: Pick<MindMeshConfig, "rag" | "ingestion">) {
	const config = { ...settings, schema: { path: "unused.json" } } as MindMeshConfig;
	const services = await createMindMesh(config, {
		llmProvider: null,
		prompts: {} as Prompts,
		graphStore: new MemoryGraphStore(),
		vectorStore: createMemoryVectorStore(),
		appDataStore: new SqliteAppDataStore(":memory:"),
	});
	const { contextTopK, contextDepth } = services.ingestionService.ingestion;
	const runtime = describeRuntime(config);
	assert.deepEqual([runtime.ingestContextTopK, runtime.ingestContextDepth], [contextTopK, contextDepth], "the runtime summary shows what ingestion uses");
	return [contextTopK, contextDepth];
}

describe("ingestion context settings", () => {
	it("use the ingestion settings when they are configured", async () => {
		assert.deepEqual(await contextSettings({ rag: { topK: 8, depth: 3 }, ingestion: { contextTopK: 2, contextDepth: 2 } }), [2, 2]);
	});

	it("fall back to the rag settings when they are not", async () => {
		assert.deepEqual(await contextSettings({ rag: { topK: 8, depth: 3 }, ingestion: { mode: "hitl" } }), [8, 3]);
		assert.deepEqual(await contextSettings({ rag: { topK: 8, depth: 3 }, ingestion: { contextTopK: 2 } }), [2, 3], "each setting falls back on its own");
	});

	it("use 15 and 1 when neither section sets them", async () => {
		assert.deepEqual(await contextSettings({ ingestion: {} }), [15, 1]);
	});
});

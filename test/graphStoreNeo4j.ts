// Runs the rules every graph store follows on the Neo4j database in config.json (npm run test:neo4j), to prove that
// Neo4j and SQLite behave the same. It writes only "zztest_" records, deletes them after each test, and at the end
// checks that the numbers of nodes and relations are what they were.
import assert from "node:assert/strict";
import { after, before } from "node:test";
import { Neo4jGraphStore } from "../src/adapters/neo4j/neo4jGraphStore.ts";
import { getConfig } from "../src/core/config.ts";
import { graphStoreContract } from "./helpers/graphStoreContract.ts";

const settings = getConfig().graph.neo4j;
if (!settings) {
	throw new Error("Missing graph.neo4j settings in config.json.");
}

async function count(): Promise<{ nodes: number; relations: number }> {
	const store = new Neo4jGraphStore(settings!);
	try {
		const { nodeIds, relationIds } = await store.listIds();
		return { nodes: nodeIds.length, relations: relationIds.length };
	} finally {
		await store.close();
	}
}

let atStart: { nodes: number; relations: number };
before(async () => {
	atStart = await count();
});
after(async () => {
	const atEnd = await count();
	console.log(`nodes and relations before: ${JSON.stringify(atStart)}, after: ${JSON.stringify(atEnd)}`);
	assert.deepEqual(atEnd, atStart, "the test left something behind");
});

graphStoreContract("Neo4j", async () => new Neo4jGraphStore(settings));

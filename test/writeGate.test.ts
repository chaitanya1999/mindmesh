// Hard rule: every graph write goes through GraphWriteService, so Neo4j and Chroma stay in step and every
// write passes the same checks. This test fails if any other source file calls a store write method.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = path.join(ROOT, "src");

// Stores are always referenced as `...Store` (graphStore, vectorStore, this.graphStore, ...); GraphWriteService
// has methods with the same names, so only calls on a store object count.
const WRITE_CALL = /[sS]tore\.(applyGraph|upsertNode|deleteNode|upsertRelation|deleteRelation|upsertGraphIndex|deleteNodes|deleteRelations|deleteRelationsForNodes|clearGraphIndex|deleteAllKnowledge|restoreGraph|deleteCollections)\(/g;

// Files allowed to write directly, each with the reason.
const ALLOWED = new Map([
	["src/core/graph/graphWriteService.ts", "the gate itself"],
	["src/adapters/neo4j/neo4jGraphStore.ts", "the Neo4j store implementation"],
	["src/adapters/chroma/chromaVectorStore.ts", "the Chroma store implementation"],
	["src/apps/cli/clearChroma.ts", "Chroma recovery CLI: drops the configured collections through the Chroma store alone, so it works when the other settings are broken"],
]);

function sourceFiles(directory: string): string[] {
	return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
		const fullPath = path.join(directory, entry.name);
		if (entry.isDirectory()) {
			return entry.name === "web" ? [] : sourceFiles(fullPath);
		}
		return /\.(js|ts)$/.test(entry.name) ? [fullPath] : [];
	});
}

describe("graph write gate", () => {
	it("only GraphWriteService (and the listed exceptions) call store write methods", () => {
		const offenders: string[] = [];
		for (const file of sourceFiles(SRC)) {
			const relative = path.relative(ROOT, file).split(path.sep).join("/");
			if (ALLOWED.has(relative)) {
				continue;
			}
			const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
			lines.forEach((line, index) => {
				for (const match of line.matchAll(WRITE_CALL)) {
					offenders.push(`${relative}:${index + 1} calls .${match[1]}()`);
				}
			});
		}

		assert.deepEqual(offenders, [], `Graph writes must go through GraphWriteService:\n${offenders.join("\n")}`);
	});
});

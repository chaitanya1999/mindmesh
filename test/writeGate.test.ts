// Hard rules: every graph write goes through GraphWriteService, so Neo4j and Chroma stay in step and every
// write passes the same checks; every proposal write goes through ProposalStorage, so the app data store and the
// proposal index stay in step. This test fails if any other source file calls a store write method.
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

// Proposal writes: the app data store's proposal methods (ProposalStorage has methods with the same names, so
// only calls through an app data store count) and the search store's proposal index methods.
const PROPOSAL_WRITE_CALL = /(?:[aA]ppData(?:Store)?\.proposals\.(create|createMany|update|delete|clear)|\.(upsertProposalIndex|deleteProposalIndex|clearProposalIndex))\(/g;

const PROPOSAL_ALLOWED = new Map([
	["src/core/proposals/proposalStorage.ts", "the gate itself"],
	["src/adapters/sqlite/proposals.ts", "the SQLite proposal store implementation"],
	["src/adapters/chroma/chromaVectorStore.ts", "the Chroma store implementation"],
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

// "file:line calls .method()" for every call matching `pattern` outside the allowed files.
function offendingCalls(pattern: RegExp, allowed: Map<string, string>): string[] {
	const offenders: string[] = [];
	for (const file of sourceFiles(SRC)) {
		const relative = path.relative(ROOT, file).split(path.sep).join("/");
		if (allowed.has(relative)) {
			continue;
		}
		const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
		lines.forEach((line, index) => {
			for (const match of line.matchAll(pattern)) {
				offenders.push(`${relative}:${index + 1} calls .${match.slice(1).find(Boolean)}()`);
			}
		});
	}
	return offenders;
}

describe("graph write gate", () => {
	it("only GraphWriteService (and the listed exceptions) call store write methods", () => {
		const offenders = offendingCalls(WRITE_CALL, ALLOWED);
		assert.deepEqual(offenders, [], `Graph writes must go through GraphWriteService:\n${offenders.join("\n")}`);
	});
});

describe("proposal write gate", () => {
	it("only ProposalStorage (and the listed exceptions) write proposals or the proposal index", () => {
		const offenders = offendingCalls(PROPOSAL_WRITE_CALL, PROPOSAL_ALLOWED);
		assert.deepEqual(offenders, [], `Proposal writes must go through ProposalStorage:\n${offenders.join("\n")}`);
	});

	it("the pattern catches a direct write", () => {
		const samples = [
			"await appData.proposals.create(note);",
			"await appData.proposals.createMany(notes);",
			"await appData.proposals.update(note);",
			"this.appDataStore.proposals.delete(ids)",
			"await vectorStore.clearProposalIndex()",
		];
		assert.deepEqual(samples.map((sample) => [...sample.matchAll(PROPOSAL_WRITE_CALL)].length), [1, 1, 1, 1, 1]);
		assert.equal([..."await this.proposals.update(note);".matchAll(PROPOSAL_WRITE_CALL)].length, 0, "ProposalStorage's own methods are the gate, not a direct write");
	});
});

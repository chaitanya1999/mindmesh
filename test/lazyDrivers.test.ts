// The provider factories load only the configured provider, so a setup without Neo4j, Chroma or Gemini runs
// without their npm packages. A child process blocks those packages as if they were not installed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, it } from "node:test";
import { importOptional } from "../src/shared/modules.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const url = (relative: string) => pathToFileURL(path.join(ROOT, relative)).href;
const OPTIONAL_PACKAGES = ["neo4j-driver", "chromadb", "@chroma-core/default-embed", "@google/genai"];

// Runs in the child: every check reports { ok, message }.
const CHILD = `
import { registerHooks } from "node:module";
const blocked = ${JSON.stringify(OPTIONAL_PACKAGES)};
registerHooks({
	resolve(specifier, context, nextResolve) {
		if (blocked.some((name) => specifier === name || specifier.startsWith(name + "/"))) {
			const error = new Error("Cannot find package '" + specifier + "' imported from " + context.parentURL);
			error.code = "ERR_MODULE_NOT_FOUND";
			throw error;
		}
		return nextResolve(specifier, context);
	},
});
const config = {
	graph: { provider: "neo4j", neo4j: { uri: "bolt://127.0.0.1:1", username: "u", password: "p" } },
	vector: { provider: "chroma", chroma: { path: "http://127.0.0.1:1" } },
	embedding: { provider: "hub", hub: { baseUrl: "http://127.0.0.1:1", apiKey: "k" }, gemini: { apiKey: "k" } },
	llm: {
		provider: "ollama",
		ollama: { baseUrl: "http://127.0.0.1:1", model: "m" },
		hub: { baseUrl: "http://127.0.0.1:1", apiKey: "k", model: "m" },
		custom: { subProvider: "local", local: { endpoint: "http://127.0.0.1:1" } },
		gemini: { apiKey: "k" },
	},
};
const results = {};
async function check(name, run) {
	try {
		await run();
		results[name] = { ok: true };
	} catch (error) {
		results[name] = { ok: false, message: error.message };
	}
}
const { createLlmProvider } = await import(${JSON.stringify(url("src/adapters/llm/providerFactory.ts"))});
const { createEmbeddingProvider } = await import(${JSON.stringify(url("src/adapters/embedding/providerFactory.ts"))});
const { createGraphStore } = await import(${JSON.stringify(url("src/adapters/graph/providerFactory.ts"))});
const { createVectorStore } = await import(${JSON.stringify(url("src/adapters/chroma/providerFactory.ts"))});
await check("web server module", () => import(${JSON.stringify(url("src/apps/api/server.ts"))}));
await check("MCP server module", () => import(${JSON.stringify(url("src/apps/mcp/server.ts"))}));
for (const name of ["ollama", "hub", "custom", "gemini"]) {
	await check("llm " + name, () => createLlmProvider(config, name));
}
await check("embedding hub", () => createEmbeddingProvider(config));
await check("embedding gemini", () => createEmbeddingProvider({ ...config, embedding: { provider: "gemini", gemini: { apiKey: "k" } } }));
await check("graph neo4j", () => createGraphStore(config, { baseDir: "." }));
await check("graph sqlite", async () => (await createGraphStore({ ...config, graph: { provider: "sqlite", sqlite: { path: ":memory:" } } }, { baseDir: "." })).close());
await check("vector chroma", () => createVectorStore(config));
process.stdout.write(JSON.stringify(results));
`;

describe("optional driver packages", () => {
	it("are loaded only for the configured provider", () => {
		const child = spawnSync(process.execPath, ["--input-type=module", "-e", CHILD], { cwd: ROOT, encoding: "utf8" });
		assert.equal(child.status, 0, child.stderr);
		const results = JSON.parse(child.stdout);

		for (const name of ["web server module", "MCP server module", "llm ollama", "llm hub", "llm custom", "embedding hub", "graph sqlite"]) {
			assert.deepEqual(results[name], { ok: true }, `${name} must load without the optional packages`);
		}
		const missing = {
			"llm gemini": "@google/genai",
			"embedding gemini": "@google/genai",
			"graph neo4j": "neo4j-driver",
			"vector chroma": "chromadb",
		};
		for (const [name, packageName] of Object.entries(missing)) {
			assert.equal(results[name].ok, false, `${name} must fail without ${packageName}`);
			assert.match(results[name].message, new RegExp(`needs the npm package "${packageName}".*npm install ${packageName}`));
		}
	});
});

describe("importOptional()", () => {
	// Held in variables so the type checker does not look for these packages.
	const missingPackage = "zztest-missing-package";
	const otherPackage = "zztest-other-package";

	it("names a missing package and how to install it", async () => {
		await assert.rejects(
			importOptional(() => import(missingPackage), { packageName: "zztest-missing-package", usedFor: "The test provider" }),
			{ message: 'The test provider needs the npm package "zztest-missing-package", which is not installed. Run: npm install zztest-missing-package' },
		);
	});

	it("passes other failures through unchanged", async () => {
		await assert.rejects(
			importOptional(() => import(otherPackage), { packageName: "zztest-missing-package", usedFor: "The test provider" }),
			(error: NodeJS.ErrnoException) => error.code === "ERR_MODULE_NOT_FOUND" && error.message.includes("zztest-other-package"),
		);
		const broken = new Error("syntax problem in the provider");
		await assert.rejects(importOptional(async () => { throw broken; }, { packageName: "x", usedFor: "y" }), broken);
	});
});

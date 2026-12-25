// Config placeholders are replaced inside parsed string values, so special characters survive intact.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PROJECT_ROOT, applyPlaceholders, readReplacementsFile } from "../src/core/config.ts";

describe("applyPlaceholders", () => {
	it("replaces placeholders in parsed values and keeps special characters and types", () => {
		const placeholderConfig = {
			graph: { neo4j: { password: "{{NEO4J_PASSWORD}}", uri: "bolt://{{HOST}}:7687" } },
			logging: { directory: "{{LOG_DIR}}", enabled: "{{LOG_ENABLED}}" },
			rag: { topK: "{{TOP_K}}" },
			list: ["{{NEO4J_PASSWORD}}"],
			unused: "{{NOT_PROVIDED}}",
		};
		const placeholderValues = {
			NEO4J_PASSWORD: "a\"b\\c",
			HOST: "localhost",
			LOG_DIR: "C:\\new\\temp\\mindmesh",
			LOG_ENABLED: true,
			TOP_K: 5,
		};
		const unresolvedPlaceholders = new Set<string>();
		const resolvedConfig = applyPlaceholders(placeholderConfig, placeholderValues, unresolvedPlaceholders) as {
			graph: { neo4j: { password: string; uri: string } };
			logging: { directory: string; enabled: unknown };
			rag: { topK: unknown };
			list: string[];
			unused: string;
		};
		assert.equal(resolvedConfig.graph.neo4j.password, "a\"b\\c", "Quotes and backslashes in a replacement must be kept exactly.");
		assert.equal(resolvedConfig.logging.directory, "C:\\new\\temp\\mindmesh", "A Windows path must not be turned into escape sequences.");
		assert.equal(resolvedConfig.graph.neo4j.uri, "bolt://localhost:7687", "A placeholder inside a longer string should be replaced.");
		assert.ok(resolvedConfig.logging.enabled === true && resolvedConfig.rag.topK === 5, "A whole-string placeholder should keep the replacement's type.");
		assert.equal(resolvedConfig.list[0], "a\"b\\c", "Placeholders inside arrays should be replaced.");
		assert.ok(resolvedConfig.unused === "{{NOT_PROVIDED}}" && [...unresolvedPlaceholders].join(",") === "NOT_PROVIDED", "Unknown placeholders should stay as is and be reported.");
		assert.equal(placeholderConfig.graph.neo4j.password, "{{NEO4J_PASSWORD}}", "applyPlaceholders must not modify its input.");
	});
});

describe("readReplacementsFile", () => {
	let replacementsDir = "";
	before(async () => {
		replacementsDir = await fs.mkdtemp(path.join(os.tmpdir(), "kg-replacements-"));
	});
	after(async () => {
		await fs.rm(replacementsDir, { recursive: true, force: true });
	});

	it("fails loudly on a broken file and names it", async () => {
		const brokenReplacementsPath = path.join(replacementsDir, "broken.json");
		await fs.writeFile(brokenReplacementsPath, "{ \"NEO4J_PASSWORD\": ", "utf8");
		assert.throws(() => readReplacementsFile(brokenReplacementsPath), /broken\.json/, "A broken replacements file must fail loudly and name the file.");
	});

	it("rejects a file that is not a JSON object", async () => {
		const arrayReplacementsPath = path.join(replacementsDir, "array.json");
		await fs.writeFile(arrayReplacementsPath, "[1, 2]", "utf8");
		assert.throws(() => readReplacementsFile(arrayReplacementsPath), /must contain a JSON object/, "A replacements file that is not an object must be rejected.");
	});

	it("allows a missing file", () => {
		assert.equal(Object.keys(readReplacementsFile(path.join(replacementsDir, "missing.json"))).length, 0, "A missing replacements file is allowed.");
	});
});

// PROJECT_ROOT is two folders up from src/core/config.ts (docs/knownIssues.md). Moving config.ts to another depth
// would point config.json and the app data store at the wrong folder; this test fails instead.
describe("PROJECT_ROOT", () => {
	it("is the repository root", () => {
		const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
		assert.equal(PROJECT_ROOT, repositoryRoot);
		assert.ok(existsSync(path.join(PROJECT_ROOT, "package.json")), "package.json sits in PROJECT_ROOT");
	});
});

// The minimum Node.js version is stated in the README and enforced by npm install (engines + engine-strict).
// MindMesh's own code cannot check it: a Node too old to strip types never loads a .ts file.
describe("Node.js version requirement", () => {
	it("package.json, .npmrc and the README agree, and this Node meets it", async () => {
		const { engines } = JSON.parse(await fs.readFile(path.join(PROJECT_ROOT, "package.json"), "utf8"));
		const minimum = /^>=(\d+)\.(\d+)\.0$/.exec(engines?.node ?? "");
		assert.ok(minimum, `engines.node is ">=<major>.<minor>.0" (got ${engines?.node})`);
		const [major, minor] = [Number(minimum[1]), Number(minimum[2])];

		assert.match(await fs.readFile(path.join(PROJECT_ROOT, ".npmrc"), "utf8"), /^engine-strict=true$/m);
		const readme = await fs.readFile(path.join(PROJECT_ROOT, "README.md"), "utf8");
		assert.ok(readme.includes(`MindMesh needs Node.js ${major}.${minor} or newer`), "the README states the same minimum");

		const [runningMajor = 0, runningMinor = 0] = process.versions.node.split(".").map(Number);
		assert.ok(runningMajor > major || (runningMajor === major && runningMinor >= minor), `Node ${process.versions.node} is below ${major}.${minor}`);
	});
});

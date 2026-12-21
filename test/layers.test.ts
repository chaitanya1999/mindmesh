import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

// Layer rules for src/ (docs/architecture.md):
//   apps -> bootstrap -> core + adapters; adapters -> core/contracts only; every layer -> shared.
//   core never imports an adapter, an app or the composition root; shared imports nothing from the project;
//   the browser code (apps/web) imports only itself and shared.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = path.join(ROOT, "src");

function sourceFiles(dir: string): string[] {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			return sourceFiles(full);
		}
		return /\.(js|ts)$/.test(entry.name) && !entry.name.endsWith(".bundle.js") ? [full] : [];
	});
}

// Project-relative "src/..." paths this file imports (static, re-exports and dynamic imports with a literal path).
function projectImports(file: string): string[] {
	const text = fs.readFileSync(file, "utf8");
	const specifiers = [
		...text.matchAll(/\b(?:import|export)\s[^"'`;]*?\bfrom\s*["']([^"']+)["']/g),
		...text.matchAll(/\bimport\s*["']([^"']+)["']/g),
		...text.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g),
	].map((match) => match[1] ?? "");
	return specifiers
		.filter((specifier) => specifier.startsWith("."))
		.map((specifier) => path.relative(ROOT, path.resolve(path.dirname(file), specifier)).split(path.sep).join("/"));
}

function layerOf(relativePath: string): string {
	const parts = relativePath.split("/");
	if (parts[0] !== "src") {
		return "outside";
	}
	if (parts[1] === "apps") {
		return parts[2] === "web" ? "web" : "apps";
	}
	return parts[1];
}

const FORBIDDEN: Record<string, string[]> = {
	core: ["adapters", "apps", "web", "bootstrap", "outside"],
	shared: ["core", "adapters", "apps", "web", "bootstrap", "outside"],
	adapters: ["apps", "web", "bootstrap", "outside"],
	bootstrap: ["apps", "web", "outside"],
	apps: ["web", "outside"],
	web: ["core", "adapters", "apps", "bootstrap", "outside"],
};

describe("layer boundaries", () => {
	const files = sourceFiles(SRC);

	it("finds the source files of every layer", () => {
		const layers = new Set(files.map((file) => layerOf(path.relative(ROOT, file).split(path.sep).join("/"))));
		for (const layer of Object.keys(FORBIDDEN)) {
			assert.ok(layers.has(layer), `no files found for layer ${layer}`);
		}
	});

	it("no file imports a layer it must not depend on", () => {
		const violations: string[] = [];
		for (const file of files) {
			const from = path.relative(ROOT, file).split(path.sep).join("/");
			const forbidden = FORBIDDEN[layerOf(from)] ?? [];
			for (const target of projectImports(file)) {
				if (forbidden.includes(layerOf(target))) {
					violations.push(`${from} -> ${target}`);
				}
			}
		}
		assert.deepEqual(violations, []);
	});

	it("adapters import nothing from core except core/contracts", () => {
		const violations = files
			.map((file) => path.relative(ROOT, file).split(path.sep).join("/"))
			.filter((from) => layerOf(from) === "adapters")
			.flatMap((from) => projectImports(path.join(ROOT, from))
				.filter((target) => layerOf(target) === "core" && !target.startsWith("src/core/contracts/"))
				.map((target) => `${from} -> ${target}`));
		assert.deepEqual(violations, []);
	});

	it("only the composition root and the connection-check CLIs import adapters outside src/adapters", () => {
		const allowed = new Set([
			"src/bootstrap/createMindMesh.ts",
			"src/apps/cli/testConnections.ts",
			"src/apps/cli/testLlm.ts",
		]);
		const importers = files
			.map((file) => path.relative(ROOT, file).split(path.sep).join("/"))
			.filter((from) => layerOf(from) !== "adapters")
			.filter((from) => projectImports(path.join(ROOT, from)).some((target) => layerOf(target) === "adapters"));
		assert.deepEqual(importers.filter((from) => !allowed.has(from)), []);
	});
});

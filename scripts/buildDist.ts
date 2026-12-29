// Builds dist/: MindMesh as plain JavaScript that runs with Node alone, for a machine where `npm install` is not
// possible (README, "Run without npm install"). Usage: npm run build:dist
//
//   dist/server/web.js, mcp.js   the two servers, with every npm package they need inside (Express, the MCP SDK, ...)
//   dist/server/*-<hash>.js      code the servers share, and parts loaded only when used (drivers, document readers)
//   dist/server/pdf.worker.mjs   the PDF reader's second file, which it opens by this name next to its own code
//   dist/web/                    the browser app (index.html, styles.css, app.bundle.js with Preact inside)
//
// The two folder levels matter: src/core/config.ts finds the repository root two folders above its own file, and
// src/apps/api/server.ts finds the browser app in ../web. From dist/server both give the right folder.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { isMainModule } from "../src/shared/process.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Left out: they contain compiled code, which a JavaScript file cannot carry. They load only with search.vector: true;
// MindMesh then stops with the message that names the missing package.
const LEFT_OUT = ["chromadb", "@chroma-core/default-embed"];

// Older (CommonJS) packages call require(), which an ES module does not have.
const REQUIRE_BANNER = "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);";

export async function buildDist(outDir: string = path.join(ROOT, "dist")): Promise<string[]> {
	const serverDir = path.join(outDir, "server");
	const webDir = path.join(outDir, "web");
	// Chunk names change with their content, so files of an earlier build would stay behind.
	fs.rmSync(serverDir, { recursive: true, force: true });
	fs.rmSync(webDir, { recursive: true, force: true });

	await build({
		absWorkingDir: ROOT,
		entryPoints: { web: "src/apps/api/server.ts", mcp: "src/apps/mcp/server.ts" },
		outdir: serverDir,
		bundle: true,
		splitting: true,
		format: "esm",
		platform: "node",
		target: "node22.18",
		external: LEFT_OUT,
		banner: { js: REQUIRE_BANNER },
		// Names stay readable, so an error on the other machine still says where it happened.
		minifyWhitespace: true,
		minifySyntax: true,
		logLevel: "warning",
	});
	fs.copyFileSync(path.join(ROOT, "node_modules", "pdfjs-dist", "legacy", "build", "pdf.worker.min.mjs"), path.join(serverDir, "pdf.worker.mjs"));
	await build({
		absWorkingDir: ROOT,
		entryPoints: ["src/apps/web/app.js"],
		outfile: path.join(webDir, "app.bundle.js"),
		bundle: true,
		format: "esm",
		jsx: "automatic",
		jsxImportSource: "preact",
		loader: { ".js": "jsx" },
		minify: true,
		logLevel: "warning",
	});
	for (const file of ["index.html", "styles.css"]) {
		fs.copyFileSync(path.join(ROOT, "src", "apps", "web", file), path.join(webDir, file));
	}

	return [serverDir, webDir].flatMap((dir) => fs.readdirSync(dir).map((name) => path.join(dir, name)));
}

if (isMainModule(import.meta.url)) {
	const files = await buildDist();
	const bytes = files.reduce((sum, file) => sum + fs.statSync(file).size, 0);
	console.log(`Built dist/: ${files.length} files, ${(bytes / 1024 / 1024).toFixed(1)} MB. Start it with: node dist/server/web.js, node dist/server/mcp.js`);
}

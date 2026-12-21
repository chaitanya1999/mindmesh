// Safe schema file writes: the schema file is written atomically (temp file + rename, retried while Windows holds
// the file), and the schema editor's save is refused with 409 when the file changed since it was loaded.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";
import { writeFileAtomic } from "../src/shared/files.ts";
import { createApp } from "../src/apps/api/server.ts";
import { TEST_SCHEMA, createTestServices, records, startHttp } from "./helpers/testServices.ts";
import type { TestHttp } from "./helpers/testServices.ts";

function lockError(code: string): Error {
	return Object.assign(new Error(`${code}: file is locked`), { code });
}

describe("writeFileAtomic", () => {
	let directory: string;
	let target: string;
	beforeEach(() => {
		directory = fs.mkdtempSync(path.join(os.tmpdir(), "mindmesh-atomic-"));
		target = path.join(directory, "graphSchema.json");
		fs.writeFileSync(target, "old\n");
	});
	afterEach(() => {
		mock.restoreAll();
		fs.rmSync(directory, { recursive: true, force: true });
	});

	it("replaces the file and leaves no temp file behind", () => {
		writeFileAtomic(target, "new\n");

		assert.equal(fs.readFileSync(target, "utf8"), "new\n");
		assert.deepEqual(fs.readdirSync(directory), ["graphSchema.json"]);
	});

	it("retries while the file is locked, then succeeds", () => {
		const realRename = fs.renameSync;
		let calls = 0;
		mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
			calls += 1;
			if (calls < 3) {
				throw lockError(calls === 1 ? "EBUSY" : "EPERM");
			}
			return realRename(from, to);
		});

		writeFileAtomic(target, "new\n");

		assert.equal(calls, 3);
		assert.equal(fs.readFileSync(target, "utf8"), "new\n");
		assert.deepEqual(fs.readdirSync(directory), ["graphSchema.json"]);
	});

	it("keeps the original file intact and removes the temp file when the rename keeps failing", () => {
		let calls = 0;
		mock.method(fs, "renameSync", () => {
			calls += 1;
			throw lockError("EACCES");
		});

		assert.throws(() => writeFileAtomic(target, "new\n"), /EACCES/);
		assert.equal(calls, 5, "gives up after five attempts");
		assert.equal(fs.readFileSync(target, "utf8"), "old\n");
		assert.deepEqual(fs.readdirSync(directory), ["graphSchema.json"]);
	});

	it("does not retry errors other than a locked file", () => {
		let calls = 0;
		mock.method(fs, "renameSync", () => {
			calls += 1;
			throw lockError("EXDEV");
		});

		assert.throws(() => writeFileAtomic(target, "new\n"), /EXDEV/);
		assert.equal(calls, 1);
		assert.equal(fs.readFileSync(target, "utf8"), "old\n");
	});
});

describe("Schema editor save against a changed file", async () => {
	const services = await createTestServices({ mode: "hitl" });
	let http: TestHttp;
	before(async () => {
		http = await startHttp(createApp(services));
	});
	after(async () => {
		await http.close();
		services.cleanUp();
	});
	beforeEach(() => services.reset());

	const withType = (name: string) => ({ ...TEST_SCHEMA, nodeTypes: [...TEST_SCHEMA.nodeTypes, { name, description: `${name} type.` }] });

	async function approveTypeSuggestion() {
		services.llmProvider.nextResponse = records("NODE_CREATE|flow_x|Flow X|flow|||", "NODE_TYPE_SUGGESTION|flow|A business flow.|No type fits.");
		const id = (await http.post("/api/ingest", { text: "Flow X.", userName: "author" })).body.hitlNote.id;
		const approved = await http.post(`/api/hitl/notes/${encodeURIComponent(id)}/approve`, { reviewedBy: "reviewer" });
		assert.equal(approved.status, 200);
	}

	it("returns a content hash with the schema and a new one after a save", async () => {
		const loaded = await http.get("/api/schema");
		assert.match(loaded.body.contentHash, /^[0-9a-f]{16}$/);

		const saved = await http.put("/api/schema", { schema: withType("report"), expectedHash: loaded.body.contentHash });

		assert.equal(saved.status, 200);
		assert.notEqual(saved.body.contentHash, loaded.body.contentHash);
		assert.equal((await http.get("/api/schema")).body.contentHash, saved.body.contentHash);
		assert.ok(services.readSchema().nodeTypes.some((type) => type.name === "report"));
	});

	it("refuses a save made from a schema loaded before an approval merged a type, and keeps the merged type", async () => {
		const loaded = await http.get("/api/schema");
		await approveTypeSuggestion();

		const stale = await http.put("/api/schema", { schema: withType("report"), expectedHash: loaded.body.contentHash });

		assert.equal(stale.status, 409);
		assert.match(stale.body.error, /changed since you opened it/);
		const onDisk = services.readSchema().nodeTypes.map((type) => type.name);
		assert.ok(onDisk.includes("flow"), "the approved type is kept");
		assert.ok(!onDisk.includes("report"), "the stale save wrote nothing");
	});

	it("refuses a stale save from the JSON tab too", async () => {
		const loaded = await http.get("/api/schema");
		await approveTypeSuggestion();

		const stale = await http.put("/api/schema", { rawJson: JSON.stringify(withType("report")), expectedHash: loaded.body.contentHash });

		assert.equal(stale.status, 409);
	});

	it("keeps an editor change when an approval merges a type afterwards", async () => {
		const loaded = await http.get("/api/schema");
		assert.equal((await http.put("/api/schema", { schema: withType("report"), expectedHash: loaded.body.contentHash })).status, 200);

		await approveTypeSuggestion();

		const onDisk = services.readSchema().nodeTypes.map((type) => type.name);
		assert.ok(onDisk.includes("report") && onDisk.includes("flow"));
	});

	it("refuses a save without a hash, so a client can never skip the check", async () => {
		const before = fs.readFileSync(services.schemaPath, "utf8");

		for (const body of [{ schema: withType("report") }, { rawJson: JSON.stringify(withType("report")) }, { schema: withType("report"), expectedHash: "" }]) {
			const response = await http.put("/api/schema", body);
			assert.equal(response.status, 428);
			assert.match(response.body.error, /needs the version it was loaded from/);
		}
		assert.equal(fs.readFileSync(services.schemaPath, "utf8"), before, "nothing was written");
	});

	it("still answers 400 for an invalid schema", async () => {
		const loaded = await http.get("/api/schema");

		const invalid = await http.put("/api/schema", { rawJson: "{ not json", expectedHash: loaded.body.contentHash });

		assert.equal(invalid.status, 400);
	});
});

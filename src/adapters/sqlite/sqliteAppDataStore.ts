import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AppDataStore } from "../../core/contracts/appData.ts";
import { migrate } from "./migrations.ts";
import { SqliteProposals } from "./proposals.ts";

// The app data store in one SQLite file (Node's built-in node:sqlite; no npm package, no server). One connection,
// shared by every area. ":memory:" keeps the database in memory (tests). `textSearch: false` (search.bm25 in
// config.json) leaves out the search by words, so MindMesh also runs on a Node build without SQLite's FTS5.
export class SqliteAppDataStore implements AppDataStore {
	db: DatabaseSync;
	proposals: SqliteProposals;

	constructor(filePath: string, { textSearch = true }: { textSearch?: boolean } = {}) {
		if (!filePath) {
			throw new Error("Missing appData.sqlite.path in config.json (for example data/appdata/mindmesh.db).");
		}
		const onDisk = filePath !== ":memory:";
		const isNew = onDisk && !fs.existsSync(filePath);
		if (onDisk) {
			fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
		}
		this.db = new DatabaseSync(filePath);
		if (isNew) {
			// stderr, never stdout: the MCP server's stdout carries only protocol messages. A new, empty database
			// where one was expected (a wrong path in config.json) is visible here.
			console.warn(`[appdata] Created a new app data store at ${path.resolve(filePath)}.`);
		}
		// The web server and the MCP server open the same file. The busy timeout comes first: it makes every later
		// statement (switching to WAL, which needs the file to itself, the migrations, writes) wait for the other
		// process instead of failing at once. WAL lets one read while the other writes.
		this.db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
		migrate(this.db);
		this.proposals = new SqliteProposals(this.db, { textSearch });
	}

	async verifyConnectivity(): Promise<void> {
		this.db.prepare("SELECT 1").get();
	}

	async close(): Promise<void> {
		if (this.db.isOpen) {
			this.db.close();
		}
	}
}

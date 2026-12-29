import type { DatabaseSync } from "node:sqlite";
import type { AppDataStore } from "../../core/contracts/appData.ts";
import { openDatabase } from "./database.ts";
import { MIGRATIONS } from "./migrations.ts";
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
		this.db = openDatabase(filePath, { name: "app data store", migrations: MIGRATIONS });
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

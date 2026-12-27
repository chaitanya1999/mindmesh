import type { DatabaseSync } from "node:sqlite";

// The app data schema, one step per version: `PRAGMA user_version` holds how many steps a database has applied.
// A released step is never edited; a change to the schema is a new step at the end.
export const MIGRATIONS: readonly string[] = [
	// 1: proposals. The body is the records as pipe text; the counts are recomputed whenever the text changes.
	`CREATE TABLE proposals (
		id TEXT PRIMARY KEY,
		status TEXT NOT NULL DEFAULT 'pending',
		user_name TEXT NOT NULL DEFAULT '',
		source TEXT NOT NULL DEFAULT '',
		scope TEXT NOT NULL DEFAULT '',
		created_at TEXT NOT NULL DEFAULT '',
		user_input TEXT NOT NULL DEFAULT '',
		llm_response TEXT NOT NULL DEFAULT '',
		reviewer_notes TEXT NOT NULL DEFAULT '',
		regenerated INTEGER NOT NULL DEFAULT 0,
		regenerated_at TEXT NOT NULL DEFAULT '',
		regenerated_by TEXT NOT NULL DEFAULT '',
		regeneration_origin TEXT NOT NULL DEFAULT '',
		node_count INTEGER NOT NULL DEFAULT 0,
		relation_count INTEGER NOT NULL DEFAULT 0,
		node_delete_count INTEGER NOT NULL DEFAULT 0,
		relation_delete_count INTEGER NOT NULL DEFAULT 0,
		schema_suggestion_count INTEGER NOT NULL DEFAULT 0,
		ambiguity_count INTEGER NOT NULL DEFAULT 0,
		contradiction_count INTEGER NOT NULL DEFAULT 0
	);
	CREATE INDEX proposals_by_status_created ON proposals (status, created_at, id);`,

	// 2: full-text search (BM25) over a proposal's input and records. Triggers keep the index in step inside the
	// statement that changes the proposal. It holds the proposal's id and its own copy of the text: the rowid of
	// `proposals` is not a stable key (VACUUM may change it).
	`CREATE VIRTUAL TABLE proposals_text USING fts5(proposal_id UNINDEXED, user_input, llm_response);
	INSERT INTO proposals_text (proposal_id, user_input, llm_response) SELECT id, user_input, llm_response FROM proposals;
	CREATE TRIGGER proposals_text_insert AFTER INSERT ON proposals BEGIN
		INSERT INTO proposals_text (proposal_id, user_input, llm_response) VALUES (new.id, new.user_input, new.llm_response);
	END;
	CREATE TRIGGER proposals_text_update AFTER UPDATE OF user_input, llm_response ON proposals BEGIN
		UPDATE proposals_text SET user_input = new.user_input, llm_response = new.llm_response WHERE proposal_id = old.id;
	END;
	CREATE TRIGGER proposals_text_delete AFTER DELETE ON proposals BEGIN
		DELETE FROM proposals_text WHERE proposal_id = old.id;
	END;`,
];

function schemaVersion(db: DatabaseSync): number {
	const row = db.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined;
	return Number(row?.user_version ?? 0);
}

// Brings the database up to the latest step and returns its version. The steps run in one transaction, so a
// failed step leaves the database as it was. BEGIN IMMEDIATE takes the write lock first: when the web server and
// the MCP server start together, the second waits and then finds nothing left to do.
export function migrate(db: DatabaseSync, migrations: readonly string[] = MIGRATIONS): number {
	if (schemaVersion(db) === migrations.length) {
		return migrations.length;
	}

	db.exec("BEGIN IMMEDIATE");
	try {
		const current = schemaVersion(db);
		if (current > migrations.length) {
			throw new Error(`The app data database is at version ${current}, newer than this MindMesh knows (${migrations.length}). Update MindMesh.`);
		}
		for (const step of migrations.slice(current)) {
			db.exec(step);
		}
		db.exec(`PRAGMA user_version = ${migrations.length}`);
		db.exec("COMMIT");
	} catch (error) {
		db.exec("ROLLBACK");
		throw error;
	}
	return migrations.length;
}

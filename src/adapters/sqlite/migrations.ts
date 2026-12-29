import type { DatabaseSync } from "node:sqlite";

// The tables of each database file, one step per version: `PRAGMA user_version` holds how many steps a file has applied.
// A released step is never edited; a change to the tables is a new step at the end. The word indexes are not steps: they
// are derived, and wordIndex.ts creates and refreshes them at start when the search by words is on.

// The app data store.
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
];

// The graph store.
export const GRAPH_MIGRATIONS: readonly string[] = [
	// 1: nodes and relations. A scope is a JSON list of "dimension:value" entries. Deleting a node deletes its relations.
	`CREATE TABLE nodes (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL,
		label TEXT NOT NULL,
		type TEXT NOT NULL,
		description TEXT NOT NULL,
		scope TEXT NOT NULL,
		created_at TEXT NOT NULL,
		updated_at TEXT NOT NULL
	);
	CREATE INDEX nodes_by_type ON nodes (type);
	CREATE INDEX nodes_by_updated ON nodes (updated_at DESC, label, id);
	CREATE TABLE relations (
		id TEXT PRIMARY KEY,
		source_id TEXT NOT NULL REFERENCES nodes (id) ON DELETE CASCADE,
		target_id TEXT NOT NULL REFERENCES nodes (id) ON DELETE CASCADE,
		relation TEXT NOT NULL,
		information TEXT NOT NULL,
		description TEXT NOT NULL,
		scope TEXT NOT NULL,
		created_at TEXT NOT NULL,
		updated_at TEXT NOT NULL
	);
	CREATE INDEX relations_by_source ON relations (source_id);
	CREATE INDEX relations_by_target ON relations (target_id);
	CREATE INDEX relations_by_relation ON relations (relation);`,
];

function schemaVersion(db: DatabaseSync): number {
	const row = db.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined;
	return Number(row?.user_version ?? 0);
}

// Brings the database up to the latest step and returns its version. The steps run in one transaction, so a
// failed step leaves the database as it was. BEGIN IMMEDIATE takes the write lock first: when the web server and
// the MCP server start together, the second waits and then finds nothing left to do.
export function migrate(db: DatabaseSync, migrations: readonly string[]): number {
	if (schemaVersion(db) === migrations.length) {
		return migrations.length;
	}

	db.exec("BEGIN IMMEDIATE");
	try {
		const current = schemaVersion(db);
		if (current > migrations.length) {
			throw new Error(`The database file is at version ${current}, newer than this MindMesh knows (${migrations.length}). Update MindMesh.`);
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

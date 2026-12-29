import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "./migrations.ts";

// Opens one SQLite database file (Node's built-in node:sqlite; no npm package, no server) and brings its tables up to
// date. ":memory:" keeps the database in memory (tests). `name` is what a message calls the file.
export function openDatabase(filePath: string, { name, migrations }: { name: string; migrations: readonly string[] }): DatabaseSync {
	const onDisk = filePath !== ":memory:";
	const isNew = onDisk && !fs.existsSync(filePath);
	if (onDisk) {
		fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
	}
	const db = new DatabaseSync(filePath);
	if (isNew) {
		// stderr, never stdout: the MCP server's stdout carries only protocol messages. A new, empty database
		// where one was expected (a wrong path in config.json) is visible here.
		console.warn(`[sqlite] Created a new ${name} at ${path.resolve(filePath)}.`);
	}
	// The web server and the MCP server open the same file. The busy timeout comes first: it makes every later
	// statement (switching to WAL, which needs the file to itself, the migrations, writes) wait for the other
	// process instead of failing at once. WAL lets one read while the other writes.
	try {
		db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
		migrate(db, migrations);
	} catch (error) {
		db.close();
		throw error;
	}
	return db;
}

// All or nothing. BEGIN IMMEDIATE takes the write lock first, so nothing read inside can change before the write.
export function inTransaction<Result>(db: DatabaseSync, work: () => Result): Result {
	db.exec("BEGIN IMMEDIATE");
	try {
		const result = work();
		db.exec("COMMIT");
		return result;
	} catch (error) {
		// Some errors (a full disk) have already ended the transaction.
		if (db.isTransaction) {
			db.exec("ROLLBACK");
		}
		throw error;
	}
}

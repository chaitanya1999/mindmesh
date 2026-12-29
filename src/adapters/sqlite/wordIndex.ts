import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { searchTokens } from "../../shared/searchWords.ts";

// Raise it when searchTokens() changes: the next start then splits every record again.
const WORDS_VERSION = 1;

// One record to index: its id, and one text per word column.
export interface IndexedRecord {
	id: string;
	texts: string[];
}

function sourceOf({ texts }: IndexedRecord): string {
	return `${WORDS_VERSION}:${createHash("sha1").update(JSON.stringify(texts)).digest("hex")}`;
}

// The search by words (FTS5, BM25) over the records of one table: one row per record with its words, split by
// searchTokens(). The tokenizer only cuts at spaces then ("_" is part of a word). The index is derived from the records
// and written in the same transaction. It holds the record's id because the rowid of the records is not a stable key
// (VACUUM may change it). `source` says which texts the words were made from.
export class WordIndex {
	db: DatabaseSync;
	table: string;
	idColumn: string;
	columns: string[];

	constructor(db: DatabaseSync, { table, idColumn, columns }: { table: string; idColumn: string; columns: string[] }) {
		this.db = db;
		this.table = table;
		this.idColumn = idColumn;
		this.columns = columns;
	}

	// Creates the index if needed and indexes what is missing or outdated. Runs at every start, so the index is right
	// whatever happened before: the search by words was switched off for a while, or a MindMesh version without this
	// index wrote records.
	refresh(records: IndexedRecord[]): void {
		try {
			this.db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS ${this.table} USING fts5(${this.idColumn} UNINDEXED, source UNINDEXED, ${this.columns.join(", ")}, tokenize = "unicode61 tokenchars '_'")`);
		} catch (error) {
			if (/no such module: fts5/i.test((error as Error).message)) {
				throw new Error(`Node ${process.version} has no FTS5, the SQLite feature the search by words needs. Use another Node version (22.18 or later 22.x, or 24 or later), or set search.bm25 to false in config.json.`, { cause: error });
			}
			throw error;
		}
		const indexed = new Map((this.db.prepare(`SELECT ${this.idColumn} AS id, source FROM ${this.table}`).all() as { id: string; source: string }[]).map((row) => [row.id, row.source]));
		const outdated: IndexedRecord[] = [];
		for (const record of records) {
			if (indexed.get(record.id) === sourceOf(record)) {
				indexed.delete(record.id);
			} else {
				outdated.push(record);
			}
		}
		// What is left in `indexed`: rows of changed records, and of records that are gone.
		this.remove([...indexed.keys()]);
		outdated.forEach((record) => this.insert(record));
	}

	insert(record: IndexedRecord): void {
		const columns = [this.idColumn, "source", ...this.columns];
		this.db.prepare(`INSERT INTO ${this.table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
			.run(record.id, sourceOf(record), ...record.texts.map((text) => searchTokens(text).join(" ")));
	}

	remove(ids: string[]): void {
		if (ids.length > 0) {
			this.db.prepare(`DELETE FROM ${this.table} WHERE ${this.idColumn} IN (SELECT value FROM json_each(?))`).run(JSON.stringify(ids));
		}
	}

	replace(records: IndexedRecord[]): void {
		this.remove(records.map(({ id }) => id));
		records.forEach((record) => this.insert(record));
	}

	clear(): void {
		this.db.exec(`DELETE FROM ${this.table}`);
	}
}

// The FTS5 query for records that contain any of the words. Quoted, nothing in a word is read as query syntax.
export function anyWord(words: string[]): string {
	return words.map((word) => `"${word.replaceAll("\"", "\"\"")}"`).join(" OR ");
}

import { createHash } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { ProposalRepository } from "../../core/contracts/appData.ts";
import type { Proposal, ProposalListOptions, ProposalPage } from "../../core/contracts/records.ts";
import { searchTokens } from "../../shared/searchWords.ts";

// The proposals area of the SQLite app data store: its SQL, and rows <-> proposals.

type Row = Record<string, SQLInputValue>;

const TEXT_FIELDS = {
	status: "status",
	userName: "user_name",
	source: "source",
	scope: "scope",
	createdAt: "created_at",
	userInput: "user_input",
	llmResponse: "llm_response",
	reviewerNotes: "reviewer_notes",
	regeneratedAt: "regenerated_at",
	regeneratedBy: "regenerated_by",
	regenerationOrigin: "regeneration_origin",
} as const;

const COUNT_FIELDS = {
	nodeCount: "node_count",
	relationCount: "relation_count",
	nodeDeleteCount: "node_delete_count",
	relationDeleteCount: "relation_delete_count",
	schemaSuggestionCount: "schema_suggestion_count",
	ambiguityCount: "ambiguity_count",
	contradictionCount: "contradiction_count",
} as const;

const COLUMNS = ["id", ...Object.values(TEXT_FIELDS), "regenerated", ...Object.values(COUNT_FIELDS)];

function toRow(proposal: Proposal): Row {
	const row: Row = { id: proposal.id, regenerated: proposal.regenerated ? 1 : 0 };
	for (const [field, column] of Object.entries(TEXT_FIELDS)) {
		row[column] = String(proposal[field as keyof typeof TEXT_FIELDS] ?? "");
	}
	for (const [field, column] of Object.entries(COUNT_FIELDS)) {
		row[column] = Number(proposal[field as keyof typeof COUNT_FIELDS] ?? 0) || 0;
	}
	row.status = row.status || "pending";
	row.created_at = row.created_at || new Date().toISOString();
	return row;
}

function fromRow(row: Row): Proposal {
	const proposal = { id: String(row.id), regenerated: Number(row.regenerated) === 1 } as Proposal;
	for (const [field, column] of Object.entries(TEXT_FIELDS)) {
		(proposal as unknown as Record<string, string>)[field] = String(row[column] ?? "");
	}
	for (const [field, column] of Object.entries(COUNT_FIELDS)) {
		(proposal as unknown as Record<string, number>)[field] = Number(row[column] ?? 0);
	}
	return proposal;
}

// The word index (FTS5, BM25): one row per proposal with the words of its input and records, split by searchTokens()
// like the words of the graph. The tokenizer only cuts at spaces then ("_" is part of a word). It is derived from
// `proposals`, written in the same transaction, and holds the proposal's id because the rowid of `proposals` is not a
// stable key (VACUUM may change it). `source` says which text the words were made from (wordSource()).
const CREATE_WORD_INDEX = "CREATE VIRTUAL TABLE IF NOT EXISTS proposal_words USING fts5(proposal_id UNINDEXED, source UNINDEXED, words, tokenize = \"unicode61 tokenchars '_'\")";

// Records write a line break as "\n" (also \r, \t, \| and \\), which must not become part of the word after it.
function proposalWords(row: Row): string {
	const recordText = String(row.llm_response ?? "").replace(/\\[nrt|\\]/g, " ");
	return searchTokens(`${String(row.user_input ?? "")}\n${recordText}`).join(" ");
}

// Raise it when searchTokens() or proposalWords() changes: the next start then splits every proposal again.
const WORDS_VERSION = 1;

function wordSource(row: Row): string {
	const text = JSON.stringify([row.user_input, row.llm_response]);
	return `${WORDS_VERSION}:${createHash("sha1").update(text).digest("hex")}`;
}

function requireId(proposal: Proposal): void {
	if (!proposal?.id) {
		throw new Error("A proposal needs an id.");
	}
}

export class SqliteProposals implements ProposalRepository {
	db: DatabaseSync;
	hasWordIndex: boolean;

	constructor(db: DatabaseSync, { textSearch = true }: { textSearch?: boolean } = {}) {
		this.db = db;
		this.hasWordIndex = textSearch;
		if (textSearch) {
			this.refreshWordIndex();
		}
	}

	// Runs at every start and indexes what is missing or outdated, so the index is right whatever happened before: the
	// search by words was switched off for a while, or a MindMesh version without this index wrote proposals.
	refreshWordIndex(): void {
		this.transaction(() => {
			try {
				this.db.exec(CREATE_WORD_INDEX);
			} catch (error) {
				if (/no such module: fts5/i.test((error as Error).message)) {
					throw new Error(`Node ${process.version} has no FTS5, the SQLite feature the search by words needs. Use another Node version (22.18 or later 22.x, or 24 or later), or set search.bm25 to false in config.json.`, { cause: error });
				}
				throw error;
			}
			const indexed = new Map((this.db.prepare("SELECT proposal_id, source FROM proposal_words").all() as Row[]).map((row) => [row.proposal_id, row.source]));
			const outdated: Row[] = [];
			for (const row of this.db.prepare("SELECT id, user_input, llm_response FROM proposals").all() as Row[]) {
				if (indexed.get(row.id) === wordSource(row)) {
					indexed.delete(row.id);
				} else {
					outdated.push(row);
				}
			}
			// What is left in `indexed`: rows of changed proposals, and of proposals that are gone.
			this.deleteWords([...indexed.keys()].map(String));
			outdated.forEach((row) => this.insertWords(row));
		});
	}

	// All or nothing. BEGIN IMMEDIATE takes the write lock first, so nothing read inside can change before the write.
	transaction<Result>(work: () => Result): Result {
		this.db.exec("BEGIN IMMEDIATE");
		try {
			const result = work();
			this.db.exec("COMMIT");
			return result;
		} catch (error) {
			this.db.exec("ROLLBACK");
			throw error;
		}
	}

	insertWords(row: Row): void {
		if (this.hasWordIndex) {
			this.db.prepare("INSERT INTO proposal_words (proposal_id, source, words) VALUES (?, ?, ?)").run(row.id ?? "", wordSource(row), proposalWords(row));
		}
	}

	deleteWords(ids: string[]): void {
		if (this.hasWordIndex && ids.length > 0) {
			this.db.prepare("DELETE FROM proposal_words WHERE proposal_id IN (SELECT value FROM json_each(?))").run(JSON.stringify(ids));
		}
	}

	async create(proposal: Proposal): Promise<void> {
		this.transaction(() => this.insert(proposal));
	}

	async createMany(proposals: Proposal[]): Promise<void> {
		if (proposals.length === 0) {
			return;
		}
		this.transaction(() => proposals.forEach((proposal) => this.insert(proposal)));
	}

	// Only a pending proposal is updated, in the same statement that checks it, so an approve or reject that
	// finished meanwhile (another tab, an agent) is never undone by a late save.
	async update(proposal: Proposal): Promise<boolean> {
		requireId(proposal);
		const assignments = COLUMNS.filter((column) => column !== "id").map((column) => `${column} = :${column}`).join(", ");
		const row = toRow(proposal);
		return this.transaction(() => {
			const result = this.db.prepare(`UPDATE proposals SET ${assignments} WHERE id = :id AND status = 'pending'`).run(row);
			if (Number(result.changes) === 0) {
				return false;
			}
			this.deleteWords([proposal.id]);
			this.insertWords(row);
			return true;
		});
	}

	insert(proposal: Proposal): void {
		requireId(proposal);
		const row = toRow(proposal);
		this.db.prepare(`INSERT INTO proposals (${COLUMNS.join(", ")}) VALUES (${COLUMNS.map((column) => `:${column}`).join(", ")})`).run(row);
		this.insertWords(row);
	}

	async get(id: string): Promise<Proposal | null> {
		const row = this.db.prepare("SELECT * FROM proposals WHERE id = ?").get(String(id ?? "")) as Row | undefined;
		return row ? fromRow(row) : null;
	}

	async getMany(ids: string[]): Promise<Proposal[]> {
		const wanted = (ids ?? []).filter(Boolean).map(String);
		if (wanted.length === 0) {
			return [];
		}
		const rows = this.db.prepare("SELECT * FROM proposals WHERE id IN (SELECT value FROM json_each(?))").all(JSON.stringify(wanted)) as Row[];
		const byId = new Map(rows.map((row) => [String(row.id), fromRow(row)]));
		return wanted.map((id) => byId.get(id)).filter((proposal): proposal is Proposal => Boolean(proposal));
	}

	async list({ status = "pending", limit = 100, offset = 0, order = "oldest" }: ProposalListOptions = {}): Promise<ProposalPage> {
		const filter = { status: String(status ?? "") };
		const where = "WHERE (:status = '' OR status = :status)";
		const direction = order === "newest" ? "DESC" : "ASC";
		const total = Number((this.db.prepare(`SELECT COUNT(*) AS total FROM proposals ${where}`).get(filter) as Row).total);
		// LIMIT -1 is SQLite for "no limit".
		const rows = this.db.prepare(`SELECT * FROM proposals ${where} ORDER BY created_at ${direction}, id ${direction} LIMIT :limit OFFSET :offset`).all({
			...filter,
			limit: Number(limit) > 0 ? Number(limit) : -1,
			offset: Math.max(0, Number(offset) || 0),
		}) as Row[];
		return { notes: rows.map(fromRow), total };
	}

	// Finds nothing when the search by words is switched off. Quoted, nothing in a word is read as query syntax.
	async textSearch(words: string[], limit: number): Promise<string[]> {
		if (!this.hasWordIndex || words.length === 0) {
			return [];
		}
		const query = words.map((word) => `"${word.replaceAll("\"", "\"\"")}"`).join(" OR ");
		const rows = this.db.prepare(
			`SELECT proposals.id AS id FROM proposal_words JOIN proposals ON proposals.id = proposal_words.proposal_id
			WHERE proposal_words MATCH ? AND proposals.status = 'pending'
			ORDER BY bm25(proposal_words), proposals.id LIMIT ?`,
		).all(query, limit) as Row[];
		return rows.map((row) => String(row.id));
	}

	async delete(ids: string[]): Promise<void> {
		const doomed = (ids ?? []).filter(Boolean).map(String);
		if (doomed.length > 0) {
			this.transaction(() => {
				this.db.prepare("DELETE FROM proposals WHERE id IN (SELECT value FROM json_each(?))").run(JSON.stringify(doomed));
				this.deleteWords(doomed);
			});
		}
	}

	async clear(): Promise<number> {
		return this.transaction(() => {
			if (this.hasWordIndex) {
				this.db.exec("DELETE FROM proposal_words");
			}
			return Number(this.db.prepare("DELETE FROM proposals").run().changes);
		});
	}
}

import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { ProposalRepository } from "../../core/contracts/appData.ts";
import type { Proposal, ProposalListOptions, ProposalPage } from "../../core/contracts/records.ts";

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

export class SqliteProposals implements ProposalRepository {
	db: DatabaseSync;

	constructor(db: DatabaseSync) {
		this.db = db;
	}

	async save(proposal: Proposal): Promise<void> {
		if (!proposal?.id) {
			throw new Error("A proposal needs an id.");
		}
		const updates = COLUMNS.filter((column) => column !== "id").map((column) => `${column} = excluded.${column}`).join(", ");
		this.db.prepare(`INSERT INTO proposals (${COLUMNS.join(", ")}) VALUES (${COLUMNS.map((column) => `:${column}`).join(", ")})
			ON CONFLICT (id) DO UPDATE SET ${updates}`).run(toRow(proposal));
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

	async delete(ids: string[]): Promise<void> {
		const doomed = (ids ?? []).filter(Boolean).map(String);
		if (doomed.length > 0) {
			this.db.prepare("DELETE FROM proposals WHERE id IN (SELECT value FROM json_each(?))").run(JSON.stringify(doomed));
		}
	}

	async clear(): Promise<number> {
		return Number(this.db.prepare("DELETE FROM proposals").run().changes);
	}
}

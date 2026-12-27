import type { AppDataStore } from "../contracts/appData.ts";
import type { SearchConfig } from "../contracts/config.ts";
import type { Proposal, ProposalHit, ProposalListOptions, ProposalPage } from "../contracts/records.ts";
import { matchesScope, scopeFilterEntries } from "../contracts/scope.ts";
import type { ScopeInput } from "../contracts/scope.ts";
import type { SearchStore } from "../contracts/stores.ts";
import { searchWords } from "../../shared/searchWords.ts";
import { mergeRankings } from "../search/rankFusion.ts";
import { searchSettings } from "../search/searchSettings.ts";
import type { SearchSettings } from "../search/searchSettings.ts";
import { proposalDocument } from "./proposalDocument.ts";

// What a stored proposal reports back: the API's `hitlNote` and the debug log show it. `indexWarning` is set when
// the proposal was saved but the proposal index could not be updated.
export interface ProposalReceipt {
	id: string;
	document: string;
	metadata: Record<string, unknown>;
	indexWarning?: string;
}

// Index entries written per call when many are indexed (rebuild, restore); a failure part way keeps the batches
// before it.
const INDEX_BATCH_SIZE = 100;
// Both searches are asked for this many times the ids needed, because some are dropped afterwards: index entries with
// no proposal behind them, and proposals outside the scope filter.
const SEARCH_OVERFETCH = 4;

// The proposal index methods of the search store; the rest of it is not used here.
export type ProposalIndex = Pick<SearchStore, "upsertProposalIndex" | "deleteProposalIndex" | "queryProposalIndex" | "clearProposalIndex">;

function indexProblem(cause: unknown): string {
	const reason = cause instanceof Error ? cause.message : String(cause);
	return `The proposal search index could not be updated (${reason}). Run \`npm run kg:reindex-vectors\` to rebuild it.`;
}

// A change to a proposal that is no longer pending: it was approved or rejected (or deleted) meanwhile, for example
// in another tab or by an agent. The message says what happened without guessing why.
export function proposalNotPendingError(id: string): Error & { status: number; code: string; expose: boolean } {
	return Object.assign(new Error(`Proposal ${id} is no longer pending, so the change was not saved. Refresh the list.`), {
		status: 409,
		code: "PROPOSAL_NOT_PENDING",
		expose: true,
	});
}

function withDefaults(proposal: Proposal): Proposal {
	return { ...proposal, status: proposal.status || "pending", createdAt: proposal.createdAt || new Date().toISOString() };
}

function indexEntry(proposal: Proposal) {
	return { id: proposal.id, document: proposalDocument(proposal), scope: proposal.scope ?? "" };
}

// An index operation that was the request itself failed (admin wipe of the proposal index). `expose` lets the web
// error handler show this message instead of the generic server error.
export function proposalIndexError(cause: unknown): Error & { status: number; code: string; expose: boolean } {
	return Object.assign(new Error(indexProblem(cause), { cause }), { status: 503, code: "PROPOSAL_INDEX_SYNC_FAILED", expose: true });
}

// The one place proposals are read and written. They live in the app data store; the search store keeps only an
// embedding of each (the proposal index), written after the proposal is saved and rebuildable from it, like the
// graph vectors from Neo4j. A proposal change always wins: when only the index step fails, the change is kept and
// the problem is a warning (stderr, and `indexWarning` on a save), so a retry never stores a proposal twice.
// Search skips and removes index entries with no proposal behind them. HitlService decides what becomes a proposal and what happens to it; IngestionService
// and HybridRagService read pending proposals as context.
export class ProposalStorage {
	appData: AppDataStore;
	index: ProposalIndex;
	settings: SearchSettings;

	constructor({ appData, index, settings }: { appData: AppDataStore; index: ProposalIndex; settings?: SearchConfig }) {
		this.appData = appData;
		this.index = index;
		this.settings = searchSettings(settings);
	}

	// Runs an index step after the proposal change; returns the warning when it fails.
	async syncIndexOrWarn(sync: () => Promise<unknown>): Promise<string | undefined> {
		try {
			await sync();
			return undefined;
		} catch (error) {
			const warning = indexProblem(error);
			console.warn(`[proposals] ${warning}`);
			return warning;
		}
	}

	// Stores a new proposal.
	async create(proposal: Proposal): Promise<ProposalReceipt> {
		const stored = withDefaults(proposal);
		await this.appData.proposals.create(stored);
		return this.indexOne(stored);
	}

	// Saves a change to a pending proposal (reviewer notes, regeneration); 409 when it is no longer pending.
	async update(proposal: Proposal): Promise<ProposalReceipt> {
		const stored = withDefaults(proposal);
		if (!(await this.appData.proposals.update(stored))) {
			throw proposalNotPendingError(stored.id);
		}
		return this.indexOne(stored);
	}

	// Stores many new proposals (admin restore): all of them or none, then indexes them in batches.
	async importMany(proposals: Proposal[]): Promise<{ imported: number; indexWarning?: string }> {
		const stored = proposals.map(withDefaults);
		await this.appData.proposals.createMany(stored);
		const indexWarning = await this.syncIndexOrWarn(() => this.indexInBatches(stored));
		return { imported: stored.length, ...(indexWarning ? { indexWarning } : {}) };
	}

	async indexOne(stored: Proposal): Promise<ProposalReceipt> {
		const entry = indexEntry(stored);
		const indexWarning = await this.syncIndexOrWarn(() => this.index.upsertProposalIndex([entry]));
		const document = entry.document;

		return {
			id: stored.id,
			document,
			...(indexWarning ? { indexWarning } : {}),
			metadata: {
				status: stored.status,
				userName: stored.userName || "unknown",
				source: stored.source || "unknown",
				createdAt: stored.createdAt,
				ambiguityCount: Number(stored.ambiguityCount ?? 0),
				contradictionCount: Number(stored.contradictionCount ?? 0),
			},
		};
	}

	async get(id: string): Promise<Proposal | null> {
		return id ? this.appData.proposals.get(id) : null;
	}

	// Sorted by createdAt before the page is cut; limit 0 returns all.
	async list(options: ProposalListOptions = {}): Promise<ProposalPage> {
		return this.appData.proposals.list(options);
	}

	async listNotes(options: ProposalListOptions = {}): Promise<Proposal[]> {
		return (await this.list(options)).notes;
	}

	async delete(ids: string[]): Promise<void> {
		await this.appData.proposals.delete(ids);
		await this.syncIndexOrWarn(() => this.index.deleteProposalIndex(ids));
	}

	// Deletes every proposal and the proposal index (admin wipe).
	async clear(): Promise<{ deletedProposals: number; clearedCollections: string[] }> {
		const deletedProposals = await this.appData.proposals.clear();
		let clearedCollections: string[] = [];
		await this.syncIndexOrWarn(async () => {
			clearedCollections = await this.index.clearProposalIndex();
		});
		return { deletedProposals, clearedCollections };
	}

	// Drops the proposal index and keeps the proposals (admin wipe of vectors); rebuildIndex() restores it.
	async clearIndex(): Promise<string[]> {
		try {
			return await this.index.clearProposalIndex();
		} catch (error) {
			throw proposalIndexError(error);
		}
	}

	// The `topK` pending proposals that fit the text best: the app data store searches by words (BM25), the proposal
	// index by meaning, and the two lists are merged by rank, as GraphSearch does for the graph (a search that is
	// switched off is not asked). The proposals are read from the app data store. Index entries with no proposal behind them (left by an index delete that failed,
	// or from before the app data store) are skipped and deleted from the index. `scope` keeps proposals whose
	// ingest scope matches it (a dimension the proposal does not name matches).
	async search(query: string, topK: number, { scope = "" }: { scope?: ScopeInput } = {}): Promise<ProposalHit[]> {
		const { bm25, vector, candidates, rrfK, bm25Share } = this.settings;
		const count = Math.max(topK, candidates);
		const [textIds, indexHits] = await Promise.all([
			bm25 ? this.appData.proposals.textSearch(searchWords(query), count * SEARCH_OVERFETCH) : [],
			vector ? this.index.queryProposalIndex(query, count * SEARCH_OVERFETCH) : [],
		]);
		const distances = new Map(indexHits.map((hit) => [hit.id, hit.distance ?? null]));
		const stored = new Map((await this.appData.proposals.getMany([...new Set([...textIds, ...distances.keys()])])).map((proposal) => [proposal.id, proposal]));
		const orphans = [...distances.keys()].filter((id) => !stored.has(id));
		if (orphans.length > 0) {
			await this.syncIndexOrWarn(() => this.index.deleteProposalIndex(orphans));
		}

		const filtered = scopeFilterEntries(scope).length > 0;
		const usable = (id: string): boolean => {
			const proposal = stored.get(id);
			return proposal?.status === "pending" && (!filtered || matchesScope(proposal.scope, scope));
		};
		const byText = textIds.filter(usable).slice(0, count);
		const byMeaning = [...distances.keys()].filter(usable).slice(0, count);
		return mergeRankings(byText, byMeaning, { limit: topK, k: rrfK, bm25Share }).map((id) => ({
			...stored.get(id)!,
			distance: distances.get(id) ?? null,
			matchedBy: [...(byText.includes(id) ? ["text" as const] : []), ...(byMeaning.includes(id) ? ["meaning" as const] : [])],
		}));
	}

	// Rebuilds the proposal index from the app data store (kg:reindex-vectors, admin reindex). `fresh` empties it
	// first, so entries with no proposal behind them disappear too; without it, entries are only written.
	async rebuildIndex({ fresh = true }: { fresh?: boolean } = {}): Promise<{ clearedCollections: string[]; proposals: number }> {
		const pending = await this.listNotes({ status: "pending", limit: 0 });
		const clearedCollections = fresh ? await this.index.clearProposalIndex() : [];
		await this.indexInBatches(pending);
		return { clearedCollections, proposals: pending.length };
	}

	async indexInBatches(proposals: Proposal[]): Promise<void> {
		for (let start = 0; start < proposals.length; start += INDEX_BATCH_SIZE) {
			await this.index.upsertProposalIndex(proposals.slice(start, start + INDEX_BATCH_SIZE).map(indexEntry));
		}
	}
}

import type { AppDataStore } from "../contracts/appData.ts";
import type { Proposal, ProposalHit, ProposalListOptions, ProposalPage } from "../contracts/records.ts";
import { matchesScope, scopeFilterEntries } from "../contracts/scope.ts";
import type { ScopeInput } from "../contracts/scope.ts";
import type { SearchStore } from "../contracts/stores.ts";
import { proposalDocument } from "./proposalDocument.ts";

// What a stored proposal reports back: the API's `hitlNote` and the debug log show it.
export interface ProposalReceipt {
	id: string;
	document: string;
	metadata: Record<string, unknown>;
}

// The proposal index methods of the search store; the rest of it is not used here.
export type ProposalIndex = Pick<SearchStore, "upsertProposalIndex" | "deleteProposalIndex" | "queryProposalIndex" | "clearProposalIndex">;

// The search index is behind the app data store. `expose` lets the web error handler show this message instead of
// the generic server error: the proposal change was saved, only search by meaning is missing it.
export function proposalIndexError(cause: unknown): Error & { status: number; code: string; expose: boolean } {
	const reason = cause instanceof Error ? cause.message : String(cause);
	return Object.assign(new Error(
		`The proposal change was saved, but the proposal search index could not be updated (${reason}). `
		+ "Run `npm run kg:reindex-vectors` to rebuild it.",
		{ cause },
	), { status: 503, code: "PROPOSAL_INDEX_SYNC_FAILED", expose: true });
}

// The one place proposals are read and written. They live in the app data store; the search store keeps only an
// embedding of each (the proposal index), written after the proposal is saved and rebuildable from it, like the
// graph vectors from Neo4j. HitlService decides what becomes a proposal and what happens to it; IngestionService
// and HybridRagService read pending proposals as context.
export class ProposalStorage {
	appData: AppDataStore;
	index: ProposalIndex;

	constructor({ appData, index }: { appData: AppDataStore; index: ProposalIndex }) {
		this.appData = appData;
		this.index = index;
	}

	async syncIndex<Result>(sync: () => Promise<Result>): Promise<Result> {
		try {
			return await sync();
		} catch (error) {
			throw proposalIndexError(error);
		}
	}

	async save(proposal: Proposal): Promise<ProposalReceipt> {
		const stored: Proposal = {
			...proposal,
			status: proposal.status || "pending",
			createdAt: proposal.createdAt || new Date().toISOString(),
		};
		await this.appData.proposals.save(stored);
		const document = proposalDocument(stored);
		await this.syncIndex(() => this.index.upsertProposalIndex([{ id: stored.id, document, scope: stored.scope ?? "" }]));

		return {
			id: stored.id,
			document,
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
		await this.syncIndex(() => this.index.deleteProposalIndex(ids));
	}

	// Deletes every proposal and the proposal index (admin wipe).
	async clear(): Promise<{ deletedProposals: number; clearedCollections: string[] }> {
		const deletedProposals = await this.appData.proposals.clear();
		const clearedCollections = await this.syncIndex(() => this.index.clearProposalIndex());
		return { deletedProposals, clearedCollections };
	}

	// Drops the proposal index and keeps the proposals (admin wipe of vectors); rebuildIndex() restores it.
	async clearIndex(): Promise<string[]> {
		return this.syncIndex(() => this.index.clearProposalIndex());
	}

	// Pending proposals ranked by meaning. The index finds ids; the proposals are read from the app data store, so
	// an index entry with no proposal behind it is dropped. `scope` keeps proposals whose ingest scope matches it
	// (a dimension the proposal does not name matches); it over-fetches to keep up to `topK` results.
	async search(query: string, topK: number, { scope = "" }: { scope?: ScopeInput } = {}): Promise<ProposalHit[]> {
		const filtered = scopeFilterEntries(scope).length > 0;
		const hits = await this.index.queryProposalIndex(query, filtered ? topK * 4 : topK);
		const distanceById = new Map(hits.map((hit) => [hit.id, hit.distance ?? null]));
		const proposals = await this.appData.proposals.getMany(hits.map((hit) => hit.id));
		const found: ProposalHit[] = proposals
			.filter((proposal) => proposal.status === "pending")
			.map((proposal) => ({ ...proposal, distance: distanceById.get(proposal.id) ?? null }));
		return filtered ? found.filter((proposal) => matchesScope(proposal.scope, scope)).slice(0, topK) : found;
	}

	// Rebuilds the proposal index from the app data store (kg:reindex-vectors, admin reindex).
	async rebuildIndex(): Promise<{ clearedCollections: string[]; proposals: number }> {
		const pending = await this.listNotes({ status: "pending", limit: 0 });
		const clearedCollections = await this.index.clearProposalIndex();
		await this.index.upsertProposalIndex(pending.map((proposal) => ({ id: proposal.id, document: proposalDocument(proposal), scope: proposal.scope ?? "" })));
		return { clearedCollections, proposals: pending.length };
	}
}

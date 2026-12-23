import type { Proposal, ProposalListOptions, ProposalPage } from "../contracts/records.ts";
import type { ScopeInput } from "../contracts/scope.ts";
import type { ProposalHit, ProposalReceipt, ProposalStore } from "../contracts/stores.ts";
import { httpError } from "../../shared/httpError.ts";

// The one place proposals are read and written. HitlService decides what becomes a proposal and what happens to
// it; IngestionService and HybridRagService read pending proposals as context. None of them touches the store.
export class ProposalStorage {
	store: Partial<ProposalStore>;

	constructor({ store }: { store: Partial<ProposalStore> }) {
		this.store = store;
	}

	// For the review workflow, which needs to list, read and delete proposals.
	requireStore(): void {
		if (typeof this.store.listHitlNotes !== "function" || typeof this.store.getHitlNote !== "function" || typeof this.store.deleteHitlNotes !== "function") {
			throw httpError("The configured vector store does not support HITL notes.", 501);
		}
	}

	async save(proposal: Proposal): Promise<ProposalReceipt> {
		if (typeof this.store.upsertHitlNote !== "function") {
			throw new Error("The configured vector store does not support HITL notes.");
		}
		return this.store.upsertHitlNote(proposal);
	}

	async get(id: string): Promise<Proposal | null> {
		this.requireStore();
		return this.store.getHitlNote!(id);
	}

	// Sorted by createdAt before the page is cut; limit 0 returns all. Empty when the store keeps no proposals.
	async list(options: ProposalListOptions = {}): Promise<ProposalPage> {
		if (typeof this.store.listHitlNotePage === "function") {
			return this.store.listHitlNotePage(options);
		}
		if (typeof this.store.listHitlNotes === "function") {
			const notes = await this.store.listHitlNotes(options);
			return { notes, total: notes.length };
		}
		return { notes: [], total: 0 };
	}

	async listNotes(options: ProposalListOptions = {}): Promise<Proposal[]> {
		return (await this.list(options)).notes;
	}

	async delete(ids: string[]): Promise<void> {
		this.requireStore();
		await this.store.deleteHitlNotes!(ids);
	}

	// Deletes every proposal (admin wipe).
	async clear(): Promise<{ deletedProposals: number; clearedCollections: string[] }> {
		const count = (await this.list({ status: "", limit: 1 })).total;
		const clearedCollections = await this.store.clearHitlCollection!();
		return { deletedProposals: count, clearedCollections };
	}

	// Pending proposals ranked by meaning; `scope` keeps proposals whose ingest scope matches it. Empty when the
	// store cannot search proposals.
	async search(query: string, topK: number, options: { scope?: ScopeInput } = {}): Promise<ProposalHit[]> {
		if (typeof this.store.queryHitlNotes !== "function") {
			return [];
		}
		return this.store.queryHitlNotes(query, topK, options);
	}
}

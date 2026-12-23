import type { Proposal, ProposalListOptions, ProposalPage } from "./records.ts";

// The app's own data, as opposed to the knowledge (GraphStore) and its embeddings (SearchStore): one area per
// kind of data, all in one database. Proposals now; users, spaces and others join as areas of their own.

// Proposals as stored: the fields a proposal is made of, nothing derived from them (no previews, no document).
export interface ProposalRepository {
	// Inserts the proposal, or replaces the stored one with the same id.
	save(proposal: Proposal): Promise<void>;
	get(id: string): Promise<Proposal | null>;
	// In the order of `ids`; ids with no proposal are left out.
	getMany(ids: string[]): Promise<Proposal[]>;
	// Sorted by createdAt, then id, before the page is cut. `status` defaults to "pending"; "" lists every
	// status. `limit` 0 returns all.
	list(options?: ProposalListOptions): Promise<ProposalPage>;
	delete(ids: string[]): Promise<void>;
	// Deletes every proposal (admin wipe) and returns how many there were.
	clear(): Promise<number>;
}

export interface AppDataStore {
	readonly proposals: ProposalRepository;
	verifyConnectivity(): Promise<void>;
	close(): Promise<void>;
}

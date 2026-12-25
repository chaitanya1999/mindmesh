import type { Proposal, ProposalListOptions, ProposalPage } from "./records.ts";

// The app's own data, as opposed to the knowledge (GraphStore) and its embeddings (SearchStore): one area per
// kind of data, all in one database. Proposals now; users, spaces and others join as areas of their own.

// Proposals as stored: the fields a proposal is made of, nothing derived from them (no previews, no document).
export interface ProposalRepository {
	// Inserts a new proposal; fails when one with the same id exists.
	create(proposal: Proposal): Promise<void>;
	// Inserts all of them, or none when one fails (admin restore).
	createMany(proposals: Proposal[]): Promise<void>;
	// Replaces the stored fields of a pending proposal. Returns false, changing nothing, when there is no pending
	// proposal with that id (it was approved or rejected meanwhile, or never existed).
	update(proposal: Proposal): Promise<boolean>;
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

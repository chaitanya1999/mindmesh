import type { Proposal, ProposalListOptions, ProposalPage } from "./records.ts";

// The app's own data, as opposed to the knowledge (GraphStore) and its embeddings (SearchStore): one area per
// kind of data, all in one database. Proposals now; users, spaces and others join as areas of their own.
//
// The methods name what the app needs, not how a database does it, so a store other than SQLite (another SQL
// database, or a remote system such as a Salesforce org) is a new adapter in src/adapters/<name>/ implementing
// these interfaces, plus a case in its provider factory. Its own setup (tables, objects, migrations) stays in the
// adapter. Any store must also guarantee what the comments below promise; these are the ones a store does not get
// for free:
//
// 1. Conditional writes in one step. `update()` checks "still pending" and writes in the same operation, so two
//    requests can never both pass the check (core.md, Working Conventions). Reading first and writing later is not
//    enough. SQL: `UPDATE ... WHERE status = 'pending'` and the changed-row count. A store whose API cannot do
//    that needs server-side code that locks the record (Salesforce: an Apex REST class with SELECT ... FOR UPDATE).
// 2. All or none for a batch. `createMany()` stores every proposal or none (a transaction; Salesforce: the
//    Composite API with allOrNone).
// 3. Stable, complete paging. `list()` sorts by createdAt, then id, across all matches before cutting the page,
//    and pages by `offset` with a total count. A store that limits offsets (SOQL stops at 2000) must page another
//    way inside the adapter (after the last createdAt and id seen) and keep this behavior.
// 4. Room for the data, and calls the app can afford. Text fields hold a whole input and LLM response with no
//    length limit in the contract (a Salesforce Long Text Area stops at 131,072 characters, so longer text must be
//    split or stored as a file), and each read is one call: a store with call limits (an org's daily API limit)
//    must batch, as `getMany()` allows.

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
	// Full-text search (BM25): the ids of the pending proposals whose input or records contain any of the words
	// (searchWords(), src/shared), best first. A store indexes searchTokens() of the input and of the records (their
	// escaped line breaks decoded), together with the proposal, never later. The words can be those of a long text
	// (thousands). Not called when config.json switches the search by words off (search.bm25).
	textSearch(words: string[], limit: number): Promise<string[]>;
	delete(ids: string[]): Promise<void>;
	// Deletes every proposal (admin wipe) and returns how many there were.
	clear(): Promise<number>;
}

export interface AppDataStore {
	readonly proposals: ProposalRepository;
	verifyConnectivity(): Promise<void>;
	close(): Promise<void>;
}

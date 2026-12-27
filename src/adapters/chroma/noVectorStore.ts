import type { IndexHit, ProposalIndexHit, SearchStoreCapabilities, VectorStore } from "../../core/contracts/stores.ts";

// The vector store when config.json switches the search by meaning off (search.vector false): it keeps nothing and
// finds nothing, so saving and deleting work without a vector database and without an embedding model. After
// switching back on, `npm run kg:reindex-vectors` builds the vectors.
export class NoVectorStore implements VectorStore {
	capabilities: SearchStoreCapabilities = Object.freeze({});

	async verifyConnectivity(): Promise<void> {}
	async upsertGraphIndex(): Promise<void> {}
	async upsertNode(): Promise<void> {}
	async upsertRelation(): Promise<void> {}
	async deleteNodes(): Promise<void> {}
	async deleteRelations(): Promise<void> {}
	async deleteRelationsForNodes(): Promise<void> {}
	async upsertProposalIndex(): Promise<void> {}
	async deleteProposalIndex(): Promise<void> {}

	async queryNodes(): Promise<IndexHit[]> {
		return [];
	}

	async queryRelations(): Promise<IndexHit[]> {
		return [];
	}

	async queryProposalIndex(): Promise<ProposalIndexHit[]> {
		return [];
	}

	async listIndexIds(): Promise<{ nodeIds: string[]; relationIds: string[] }> {
		return { nodeIds: [], relationIds: [] };
	}

	async clearGraphIndex(): Promise<string[]> {
		return [];
	}

	async clearProposalIndex(): Promise<string[]> {
		return [];
	}
}

import { AdminClient, ChromaClient } from "chromadb";
import type { Collection, Metadata, Where } from "chromadb";
import type { ChromaConfig } from "../../core/contracts/config.ts";
import { previewText } from "../../shared/text.ts";
import type { EmbeddingProvider } from "../../core/contracts/providers.ts";
import type { GraphNode, GraphRelation, GraphSlice } from "../../core/contracts/records.ts";
import { formatScope, knownScopeDimensions, parseScope, scopeByDimension, scopeFilterEntries } from "../../core/contracts/scope.ts";
import type { ScopeInput, ScopeKind } from "../../core/contracts/scope.ts";

// The proposal index collection when `vector.chroma.proposalCollection` is not set; named like kg_nodes and
// kg_relationships. (Before 2026-12-25 it was `hitlCollection`, default `fleeting_notes_hitl`, from when the
// collection held the proposals themselves.)
export const DEFAULT_PROPOSAL_COLLECTION = "kg_proposals";
import type {
	CollectionInfo,
	CollectionMatches,
	IndexHit,
	ProposalIndexEntry,
	ProposalIndexHit,
	SearchStoreCapabilities,
	VectorStore,
} from "../../core/contracts/stores.ts";

function nodeDocument(node: GraphNode): string {
	return [
		node.label,
		node.name,
		node.type,
		node.description,
	].filter(Boolean).join("\n");
}

function relationDocument(relation: GraphRelation): string {
	return [
		relation.relation,
		relation.information,
		relation.description,
		`source:${relation.sourceId}`,
		`target:${relation.targetId}`,
	].filter(Boolean).join("\n");
}

// Chroma metadata holds no lists, so a scope is stored as one flag per entry ("scope:bu:roofing": true), one
// "scoped:<dimension>" flag per dimension (false when the item states no value for it, so it matches every
// filter on that dimension), and `scope` as text for display. The false flags are written for every dimension
// the schema declares (a filter cannot match a missing key); after adding a dimension, reindex the vectors.
function scopeMetadata(scope: ScopeInput): Metadata {
	const entries = parseScope(scope);
	const stated = scopeByDimension(entries);
	const dimensions = [...new Set([...knownScopeDimensions(), ...stated.keys()])].filter(Boolean);
	return {
		scope: formatScope(entries),
		...Object.fromEntries(dimensions.map((dimension) => [`scoped:${dimension}`, stated.has(dimension)])),
		...Object.fromEntries(entries.map((entry) => [`scope:${entry}`, true])),
	};
}

// Chroma's upsert merges metadata keys, so a flag of a removed scope entry would stay true. Returns the
// stale "scope:" / "scoped:" flags of the stored records, set to false, per id.
async function staleScopeFlags(collection: Collection, ids: string[]): Promise<Map<string, Metadata>> {
	const stored = await collection.get({ ids, include: ["metadatas"] });
	return new Map((stored.ids ?? []).map((id, index) => [id, Object.fromEntries(
		Object.entries(stored.metadatas?.[index] ?? {})
			.filter(([key, value]) => (key.startsWith("scope:") || key.startsWith("scoped:")) && value === true)
			.map(([key]) => [key, false]),
	)]));
}

// Per filtered dimension: the item states the filtered value, or states no value for that dimension.
function scopeWhere(scope: ScopeInput, kind: ScopeKind): Where | null {
	const conditions = [...scopeByDimension(scopeFilterEntries(scope, kind))].map(([dimension, values]) => ({
		$or: [...values.map((value) => ({ [`scope:${dimension}:${value}`]: true })), { [`scoped:${dimension}`]: false }],
	}));
	return combineWhere(...conditions) ?? null;
}

// Chroma needs $and for more than one condition.
function combineWhere(...conditions: (Where | null | undefined)[]): Where | undefined {
	const parts = conditions.filter((condition): condition is Where => Boolean(condition));
	if (parts.length === 0) {
		return undefined;
	}
	return parts.length === 1 ? parts[0] : { $and: parts };
}

function uniqueById<T extends { id: string }>(records: T[] = []): T[] {
	const byId = new Map<string, T>();

	for (const record of records) {
		if (!record?.id) {
			continue;
		}

		byId.set(record.id, record);
	}

	return [...byId.values()];
}

export class ChromaVectorStore implements VectorStore {
	// Optional features this store supports (src/core/contracts/stores.ts).
	capabilities: SearchStoreCapabilities = Object.freeze({ relationSearch: true, vectorInspection: true });
	config: ChromaConfig;
	embeddingProvider: EmbeddingProvider | null;
	connection: { host: string; port: number; ssl: boolean };
	client: ChromaClient;

	constructor(config: ChromaConfig, { embeddingProvider = null }: { embeddingProvider?: EmbeddingProvider | null } = {}) {
		this.config = config;
		this.embeddingProvider = embeddingProvider;
		const url = new URL(config.path);
		this.connection = {
			host: url.hostname,
			port: Number(url.port || (url.protocol === "https:" ? 443 : 80)),
			ssl: url.protocol === "https:",
		};
		this.client = new ChromaClient({ ...this.connection, tenant: config.tenant, database: config.database });
	}

	// Chroma server maintenance for `npm run kg:clear-chroma` only; not part of the store contracts.

	// Resets the whole Chroma server (every tenant and database), then recreates the configured tenant and database.
	async resetServer(): Promise<void> {
		await this.client.reset();
		await this.ensureTenantAndDatabase();
	}

	// Deletes every other database of the configured tenant and empties the configured one. Returns what it deleted.
	async deleteOtherDatabases(): Promise<{ deletedDatabases: string[]; emptiedCollections: string[] }> {
		const { tenant = "default_tenant", database } = this.config;
		const adminClient = new AdminClient(this.connection);
		const deletedDatabases: string[] = [];
		let emptiedCollections: string[] = [];
		for (const { name } of await adminClient.listDatabases({ tenant, limit: 1000, offset: 0 })) {
			if (name === database) {
				emptiedCollections = await this.deleteCollections((await this.client.listCollections({ limit: 1000, offset: 0 })).map((collection) => collection.name));
			} else {
				await adminClient.deleteDatabase({ name, tenant });
				deletedDatabases.push(name);
			}
		}
		await this.ensureTenantAndDatabase();
		return { deletedDatabases, emptiedCollections };
	}

	async ensureTenantAndDatabase(): Promise<void> {
		const { tenant = "default_tenant", database = "default_database" } = this.config;
		const adminClient = new AdminClient(this.connection);
		const ignoreExisting = async (operation: () => Promise<unknown>) => {
			try {
				await operation();
			} catch (error) {
				const message = String((error as Error | null)?.message ?? "").toLowerCase();
				if (!message.includes("already") && !message.includes("exists") && !message.includes("unique")) {
					throw error;
				}
			}
		};
		await ignoreExisting(() => adminClient.createTenant({ name: tenant }));
		await ignoreExisting(() => adminClient.createDatabase({ name: database, tenant }));
	}

	// Without an embedding provider Chroma embeds the text itself (its default embedding function).
	embeddingFunction(): null | undefined {
		return this.embeddingProvider ? null : undefined;
	}

	async getNodeCollection(): Promise<Collection> {
		return this.client.getOrCreateCollection({
			name: this.config.nodeCollection,
			embeddingFunction: this.embeddingFunction(),
		});
	}

	async getRelationCollection(): Promise<Collection> {
		return this.client.getOrCreateCollection({
			name: this.config.relationCollection,
			embeddingFunction: this.embeddingFunction(),
		});
	}

	// Deletes the named collections; ones that do not exist are skipped. Returns the names actually deleted.
	async deleteCollections(names: string[]): Promise<string[]> {
		const deleted: string[] = [];
		for (const name of names) {
			try {
				await this.client.deleteCollection({ name });
				deleted.push(name);
			} catch (error) {
				const message = String((error as Error | null)?.message ?? "").toLowerCase();
				if ((error as Error | null)?.name !== "ChromaNotFoundError" && !message.includes("does not exist") && !message.includes("not found")) {
					throw error;
				}
			}
		}

		return deleted;
	}

	// Drops only the graph index collections (nodes, relations); the proposal index is left alone.
	async clearGraphIndex(): Promise<string[]> {
		return this.deleteCollections([this.config.nodeCollection, this.config.relationCollection]);
	}

	// Drops the proposal index; kg:reindex-vectors rebuilds it from the app data store.
	async clearProposalIndex(): Promise<string[]> {
		return this.deleteCollections([this.proposalCollectionName()]);
	}

	proposalCollectionName(): string {
		return this.config.proposalCollection || DEFAULT_PROPOSAL_COLLECTION;
	}

	// What each configured collection is used for, by name.
	collectionRole(name: string): string {
		if (name === this.config.nodeCollection) {
			return "nodes";
		}
		if (name === this.config.relationCollection) {
			return "relations";
		}
		if (name === this.proposalCollectionName()) {
			return "proposals";
		}
		return "other";
	}

	// Every collection in the configured tenant and database, with its record count and role.
	async listCollectionsWithCounts(): Promise<CollectionInfo[]> {
		const collections = await this.client.listCollections();
		const rows: CollectionInfo[] = [];
		for (const collection of collections) {
			rows.push({ name: collection.name, count: await collection.count(), role: this.collectionRole(collection.name) });
		}
		return rows.sort((left, right) => left.name.localeCompare(right.name));
	}

	// Every id in the node and relation collections (for the admin consistency check).
	async listIndexIds(): Promise<{ nodeIds: string[]; relationIds: string[] }> {
		const nodes = await (await this.getNodeCollection()).get({ include: [] });
		const relations = await (await this.getRelationCollection()).get({ include: [] });
		return { nodeIds: nodes.ids ?? [], relationIds: relations.ids ?? [] };
	}

	// Admin vector match: one query text against several collections. A collection that cannot be queried
	// (missing, or built with a different embedding) reports its error instead of failing the whole match.
	async queryCollections(names: string[], query: string, topK = 5): Promise<CollectionMatches[]> {
		const existing = new Set((await this.client.listCollections()).map((collection) => collection.name));
		const queryEmbedding = this.embeddingProvider ? await this.embeddingProvider.embedQuery(query) : null;
		const results: CollectionMatches[] = [];
		for (const name of names) {
			if (!existing.has(name)) {
				results.push({ collection: name, error: "Collection not found." });
				continue;
			}
			try {
				// getCollection() treats a missing embedding function like null (it uses the stored configuration).
				const collection = await this.client.getCollection({ name });
				const response = await collection.query({
					queryTexts: queryEmbedding ? undefined : [query],
					queryEmbeddings: queryEmbedding ? [queryEmbedding] : undefined,
					nResults: topK,
				});
				const ids = response.ids?.[0] ?? [];
				results.push({
					collection: name,
					role: this.collectionRole(name),
					matches: ids.map((id, index) => ({
						id,
						distance: response.distances?.[0]?.[index],
						document: previewText(response.documents?.[0]?.[index] ?? "", 400),
						metadata: response.metadatas?.[0]?.[index] ?? {},
					})),
				});
			} catch (error) {
				results.push({ collection: name, error: (error as Error | null)?.message ?? String(error) });
			}
		}
		return results;
	}

	async getProposalCollection(): Promise<Collection> {
		return this.client.getOrCreateCollection({
			name: this.proposalCollectionName(),
			embeddingFunction: this.embeddingFunction(),
		});
	}

	async verifyConnectivity(): Promise<void> {
		if (typeof this.client.heartbeat === "function") {
			await this.client.heartbeat();
			return;
		}

		await this.client.listCollections();
	}

	// The proposal index (the proposalCollection): one embedding per pending proposal. The proposals themselves live in
	// the app data store; entries left from before it (the old proposal documents) never match an id there.
	async upsertProposalIndex(entries: ProposalIndexEntry[]): Promise<void> {
		const valid = (entries ?? []).filter((entry) => entry?.id);
		if (valid.length === 0) {
			return;
		}

		const collection = await this.getProposalCollection();
		const documents = valid.map((entry) => entry.document);
		await collection.upsert({
			ids: valid.map((entry) => entry.id),
			documents,
			embeddings: this.embeddingProvider ? await this.embeddingProvider.embedDocuments(documents) : undefined,
			metadatas: valid.map((entry) => ({ kind: "hitl_ingestion", scope: String(entry.scope ?? "") })),
		});
	}

	async deleteProposalIndex(ids: string[]): Promise<void> {
		const safeIds = (ids ?? []).filter(Boolean);
		if (safeIds.length === 0) {
			return;
		}

		const collection = await this.getProposalCollection();
		await collection.delete({ ids: safeIds });
	}

	async queryProposalIndex(query: string, topK: number): Promise<ProposalIndexHit[]> {
		const collection = await this.getProposalCollection();
		const results = await collection.query({
			queryTexts: this.embeddingProvider ? undefined : [query],
			queryEmbeddings: this.embeddingProvider ? [await this.embeddingProvider.embedQuery(query)] : undefined,
			nResults: topK,
		});
		const distances = results.distances?.[0] ?? [];
		return (results.ids?.[0] ?? []).map((id, index) => ({ id, distance: distances[index] ?? null }));
	}

	async upsertGraphIndex(graphPayload: GraphSlice): Promise<void> {
		const nodeCollection = await this.getNodeCollection();
		const relationCollection = await this.getRelationCollection();
		const nodes = uniqueById(graphPayload.nodes);
		const relations = uniqueById(graphPayload.relations);

		if (nodes.length > 0) {
			const documents = nodes.map(nodeDocument);
			const stale = await staleScopeFlags(nodeCollection, nodes.map((node) => node.id));
			await nodeCollection.upsert({
				ids: nodes.map((node) => node.id),
				documents,
				embeddings: this.embeddingProvider ? await this.embeddingProvider.embedDocuments(documents) : undefined,
				metadatas: nodes.map((node) => ({
					kind: "node",
					label: node.label,
					name: node.name,
					type: node.type,
					description: node.description ?? "",
					...stale.get(node.id),
					...scopeMetadata(node.scope),
				})),
			});
		}

		if (relations.length > 0) {
			const documents = relations.map(relationDocument);
			const stale = await staleScopeFlags(relationCollection, relations.map((relation) => relation.id));
			await relationCollection.upsert({
				ids: relations.map((relation) => relation.id),
				documents,
				embeddings: this.embeddingProvider ? await this.embeddingProvider.embedDocuments(documents) : undefined,
				metadatas: relations.map((relation) => ({
					kind: "relation",
					sourceId: relation.sourceId,
					targetId: relation.targetId,
					relation: relation.relation,
					information: relation.information ?? "",
					description: relation.description ?? "",
					...stale.get(relation.id),
					...scopeMetadata(relation.scope),
				})),
			});
		}
	}

	async upsertNode(node: GraphNode): Promise<void> {
		await this.upsertGraphIndex({ nodes: [node], relations: [] });
	}

	async upsertRelation(relation: GraphRelation): Promise<void> {
		await this.upsertGraphIndex({ nodes: [], relations: [relation] });
	}

	async deleteNodes(ids: string[]): Promise<void> {
		const safeIds = (ids ?? []).filter(Boolean);
		if (safeIds.length === 0) {
			return;
		}

		const collection = await this.getNodeCollection();
		if (typeof collection.delete === "function") {
			await collection.delete({ ids: safeIds });
		}
	}

	async deleteRelations(ids: string[]): Promise<void> {
		const safeIds = (ids ?? []).filter(Boolean);
		if (safeIds.length === 0) {
			return;
		}

		const collection = await this.getRelationCollection();
		if (typeof collection.delete === "function") {
			await collection.delete({ ids: safeIds });
		}
	}

	// Removes every relation vector attached to the given nodes, found by the stored sourceId/targetId
	// metadata. Unlike the relation ids Neo4j returns when it deletes a node, this also works on a retry,
	// after the node is already gone from the graph.
	async deleteRelationsForNodes(nodeIds: string[]): Promise<void> {
		const safeIds = [...new Set((nodeIds ?? []).filter(Boolean))];
		if (safeIds.length === 0) {
			return;
		}

		const collection = await this.getRelationCollection();
		await collection.delete({
			where: {
				$or: [
					{ sourceId: { $in: safeIds } },
					{ targetId: { $in: safeIds } },
				],
			},
		});
	}

	// `type` limits results to one node type, `scope` to nodes matching a scope filter (vector metadata).
	async queryNodes(query: string, topK: number, { type = "", scope = "" }: { type?: string; scope?: ScopeInput } = {}): Promise<IndexHit[]> {
		const collection = await this.getNodeCollection();
		const results = await collection.query({
			queryTexts: this.embeddingProvider ? undefined : [query],
			queryEmbeddings: this.embeddingProvider ? [await this.embeddingProvider.embedQuery(query)] : undefined,
			nResults: topK,
			where: combineWhere(type ? { type } : null, scopeWhere(scope, "node")),
		});

		const ids = results.ids?.[0] ?? [];
		const documents = results.documents?.[0] ?? [];
		const metadatas = results.metadatas?.[0] ?? [];
		const distances = results.distances?.[0] ?? [];

		return ids.map((id, index) => ({
			id,
			document: documents[index],
			metadata: metadatas[index] ?? {},
			distance: distances[index],
		}));
	}

	// `relation` limits results to one relation type, `scope` to relations matching a scope filter.
	async queryRelations(query: string, topK: number, { relation = "", scope = "" }: { relation?: string; scope?: ScopeInput } = {}): Promise<IndexHit[]> {
		const collection = await this.getRelationCollection();
		const results = await collection.query({
			queryTexts: this.embeddingProvider ? undefined : [query],
			queryEmbeddings: this.embeddingProvider ? [await this.embeddingProvider.embedQuery(query)] : undefined,
			nResults: topK,
			where: combineWhere(relation ? { relation } : null, scopeWhere(scope, "relation")),
		});

		const ids = results.ids?.[0] ?? [];
		const metadatas = results.metadatas?.[0] ?? [];
		const distances = results.distances?.[0] ?? [];

		return ids.map((id, index) => ({
			id,
			metadata: metadatas[index] ?? {},
			distance: distances[index],
		}));
	}

	async smokeTest(): Promise<void> {
		const collectionName = `kg_poc_smoke_${Date.now()}`;
		const collection = await this.client.getOrCreateCollection({
			name: collectionName,
			embeddingFunction: null,
		});
		const id = `smoke-${Date.now()}`;
		const embedding = [1, 0, 0];

		try {
			await collection.add({
				ids: [id],
				documents: ["MindMesh smoke test"],
				embeddings: [embedding],
				metadatas: [{ kind: "smoke" }],
			});

			const result = await collection.query({
				queryEmbeddings: [embedding],
				nResults: 1,
			});

			if (!result.ids?.[0]?.includes(id)) {
				throw new Error("Chroma smoke document was not returned by query.");
			}

			if (typeof collection.delete === "function") {
				await collection.delete({ ids: [id] });
			}
		} finally {
			if (typeof this.client.deleteCollection === "function") {
				await this.client.deleteCollection({ name: collectionName });
			}
		}
	}
}

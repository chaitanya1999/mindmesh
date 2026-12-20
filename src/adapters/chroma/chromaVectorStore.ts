import { AdminClient, ChromaClient } from "chromadb";
import type { Collection, Metadata, Where } from "chromadb";
import type { ChromaConfig } from "../../core/contracts/config.ts";
import type { EmbeddingProvider } from "../../core/contracts/providers.ts";
import type { GraphNode, GraphRelation, GraphSlice, Proposal, ProposalListOptions, ProposalPage } from "../../core/contracts/records.ts";
import { formatScope, knownScopeDimensions, matchesScope, parseScope, scopeByDimension, scopeFilterEntries } from "../../core/contracts/scope.ts";
import type { ScopeInput, ScopeKind } from "../../core/contracts/scope.ts";
import type {
	CollectionInfo,
	CollectionMatches,
	IndexHit,
	ProposalHit,
	ProposalReceipt,
	SearchStoreCapabilities,
	VectorStore,
} from "../../core/contracts/stores.ts";

type StoredMetadata = Record<string, unknown>;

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

function previewText(value: unknown, maxLength = 240): string {
	const text = String(value ?? "").replace(/\s+/g, " ").trim();
	return text.length > maxLength ? `${text.slice(0, maxLength - 3)}...` : text;
}

function hitlNoteDocument(note: Proposal): string {
	return [
		"Pending HITL ingestion proposal",
		`Status: ${note.status || "pending"}`,
		`User: ${note.userName || "unknown"}`,
		`Source: ${note.source || "unknown"}`,
		`Scope: ${note.scope || "none"}`,
		`Created at: ${note.createdAt || ""}`,
		"",
		"Human input:",
		String(note.userInput ?? "").trim(),
		"",
		"LLM proposed graph mutations:",
		String(note.llmResponse ?? "").trim(),
	].join("\n").trim();
}

function firstMatch(text: unknown, pattern: RegExp, fallback = ""): string {
	const match = String(text ?? "").match(pattern);
	return match?.[1]?.trim() || fallback;
}

function sectionBetween(text: unknown, startMarker: string, endMarker = ""): string {
	const raw = String(text ?? "");
	const startIndex = raw.indexOf(startMarker);
	if (startIndex === -1) {
		return "";
	}

	const contentStart = startIndex + startMarker.length;
	const endIndex = endMarker ? raw.indexOf(endMarker, contentStart) : -1;
	return raw.slice(contentStart, endIndex === -1 ? undefined : endIndex).trim();
}

function hitlNoteFromRecord(id: string, document: string, metadata: StoredMetadata = {}): Proposal {
	const text = (key: string) => (metadata[key] ? String(metadata[key]) : "");
	const userInput = sectionBetween(document, "Human input:", "LLM proposed graph mutations:");
	const llmResponse = sectionBetween(document, "LLM proposed graph mutations:");
	const userName = text("userName") || firstMatch(document, /^User:\s*(.+)$/m, "unknown");
	const createdAt = text("createdAt") || firstMatch(document, /^Created at:\s*(.+)$/m, "");
	const status = text("status") || firstMatch(document, /^Status:\s*(.+)$/m, "pending");
	const source = text("source") || firstMatch(document, /^Source:\s*(.+)$/m, "unknown");

	return {
		id,
		status,
		userName,
		source,
		scope: text("scope"),
		createdAt,
		userInput,
		llmResponse,
		document,
		inputPreview: text("inputPreview") || previewText(userInput),
		llmPreview: text("llmPreview") || previewText(llmResponse),
		nodeCount: Number(metadata.nodeCount ?? 0),
		relationCount: Number(metadata.relationCount ?? 0),
		nodeDeleteCount: Number(metadata.nodeDeleteCount ?? 0),
		relationDeleteCount: Number(metadata.relationDeleteCount ?? 0),
		schemaSuggestionCount: Number(metadata.schemaSuggestionCount ?? 0),
		ambiguityCount: Number(metadata.ambiguityCount ?? 0),
		contradictionCount: Number(metadata.contradictionCount ?? 0),
		reviewerNotes: text("reviewerNotes"),
		regenerated: metadata.regenerated === true,
		regeneratedBy: text("regeneratedBy"),
		regeneratedAt: text("regeneratedAt"),
		regenerationOrigin: text("regenerationOrigin"),
		metadata,
	};
}

// Oldest first; ties (or missing createdAt) fall back to the id, which starts with a base36 timestamp.
function compareHitlEntries(left: { id: string; createdAt: string }, right: { id: string; createdAt: string }): number {
	function timestamp(entry: { createdAt: string }) {
		const value = Date.parse(entry.createdAt || "");
		return Number.isFinite(value) ? value : 0;
	}

	return timestamp(left) - timestamp(right)
		|| String(left.id).localeCompare(String(right.id));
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

	// Drops only the graph index collections (nodes, relations). HITL notes are never touched.
	async clearGraphIndex(): Promise<string[]> {
		return this.deleteCollections([this.config.nodeCollection, this.config.relationCollection]);
	}

	// Drops the HITL proposal collection. Proposals cannot be rebuilt from Neo4j; admin wipe only.
	async clearHitlCollection(): Promise<string[]> {
		return this.deleteCollections([this.config.hitlCollection || "fleeting_notes_hitl"]);
	}

	// What each configured collection is used for, by name.
	collectionRole(name: string): string {
		if (name === this.config.nodeCollection) {
			return "nodes";
		}
		if (name === this.config.relationCollection) {
			return "relations";
		}
		if (name === (this.config.hitlCollection || "fleeting_notes_hitl")) {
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

	async getHitlCollection(): Promise<Collection> {
		return this.client.getOrCreateCollection({
			name: this.config.hitlCollection || "fleeting_notes_hitl",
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

	async upsertHitlNote(note: Proposal): Promise<ProposalReceipt> {
		if (!note?.id) {
			throw new Error("HITL note id is required.");
		}

		const collection = await this.getHitlCollection();
		const createdAt = note.createdAt || new Date().toISOString();
		const document = hitlNoteDocument({ ...note, createdAt });
		await collection.upsert({
			ids: [note.id],
			documents: [document],
			embeddings: this.embeddingProvider ? await this.embeddingProvider.embedDocuments([document]) : undefined,
			metadatas: [{
				kind: "hitl_ingestion",
				status: note.status || "pending",
				userName: note.userName || "unknown",
				source: note.source || "unknown",
				scope: String(note.scope ?? ""),
				createdAt,
				inputPreview: previewText(note.userInput),
				llmPreview: previewText(note.llmResponse),
				nodeCount: Number(note.nodeCount ?? 0),
				relationCount: Number(note.relationCount ?? 0),
				nodeDeleteCount: Number(note.nodeDeleteCount ?? 0),
				relationDeleteCount: Number(note.relationDeleteCount ?? 0),
				schemaSuggestionCount: Number(note.schemaSuggestionCount ?? 0),
				ambiguityCount: Number(note.ambiguityCount ?? 0),
				contradictionCount: Number(note.contradictionCount ?? 0),
				reviewerNotes: String(note.reviewerNotes ?? ""),
				regenerated: Boolean(note.regenerated),
				regeneratedBy: String(note.regeneratedBy ?? ""),
				regeneratedAt: String(note.regeneratedAt ?? ""),
				regenerationOrigin: String(note.regenerationOrigin ?? ""),
			}],
		});

		return {
			id: note.id,
			collection: this.config.hitlCollection || "fleeting_notes_hitl",
			document,
			metadata: {
				status: note.status || "pending",
				userName: note.userName || "unknown",
				source: note.source || "unknown",
				createdAt,
				ambiguityCount: Number(note.ambiguityCount ?? 0),
				contradictionCount: Number(note.contradictionCount ?? 0),
			},
		};
	}

	// Chroma returns records in no fixed order, so sorting after a `limit` would show an arbitrary subset.
	// Instead: read ids + metadata of every matching note (no documents, so this stays cheap), sort by
	// createdAt, cut the page, then fetch full documents for that page only.
	// `order` is "oldest" (default) or "newest"; `limit` of 0/null returns every matching note.
	async listHitlNotePage({ status = "pending", limit = 100, offset = 0, order = "oldest" }: ProposalListOptions = {}): Promise<ProposalPage> {
		const collection = await this.getHitlCollection();
		const where = status ? { status } : undefined;
		const index = await collection.get({ where, include: ["metadatas"] });
		const entries = (index.ids ?? []).map((id, position) => ({
			id,
			createdAt: String(index.metadatas?.[position]?.createdAt || ""),
		}));
		entries.sort((left, right) => compareHitlEntries(left, right));
		if (order === "newest") {
			entries.reverse();
		}

		const start = Math.max(0, Number(offset) || 0);
		const pageIds = entries
			.slice(start, limit ? start + Number(limit) : undefined)
			.map((entry) => entry.id);
		if (pageIds.length === 0) {
			return { notes: [], total: entries.length };
		}

		const result = await collection.get({ ids: pageIds });
		const noteById = new Map((result.ids ?? []).map((id, position) => [id, hitlNoteFromRecord(
			id,
			result.documents?.[position] ?? "",
			result.metadatas?.[position] ?? {},
		)]));

		return {
			notes: pageIds.map((id) => noteById.get(id)).filter((note): note is Proposal => Boolean(note)),
			total: entries.length,
		};
	}

	async listHitlNotes(options: ProposalListOptions = {}): Promise<Proposal[]> {
		return (await this.listHitlNotePage(options)).notes;
	}

	async getHitlNote(id: string): Promise<Proposal | null> {
		if (!id) {
			return null;
		}

		const collection = await this.getHitlCollection();
		const result = await collection.get({ ids: [id] });
		const noteId = result.ids?.[0];
		if (!noteId) {
			return null;
		}

		return hitlNoteFromRecord(
			noteId,
			result.documents?.[0] ?? "",
			result.metadatas?.[0] ?? {},
		);
	}

	async deleteHitlNotes(ids: string[]): Promise<void> {
		const safeIds = (ids ?? []).filter(Boolean);
		if (safeIds.length === 0) {
			return;
		}

		const collection = await this.getHitlCollection();
		if (typeof collection.delete === "function") {
			await collection.delete({ ids: safeIds });
		}
	}

	// `scope` keeps proposals whose ingest scope matches it like a node scope (a dimension the proposal does
	// not name matches). Proposals are not rebuildable, so this filters the ingest scope text after the query
	// instead of relying on per-dimension flags; it over-fetches to keep up to `topK` results.
	async queryHitlNotes(query: string, topK: number, { scope = "" }: { scope?: ScopeInput } = {}): Promise<ProposalHit[]> {
		const collection = await this.getHitlCollection();
		const filtered = scopeFilterEntries(scope).length > 0;
		const results = await collection.query({
			queryTexts: this.embeddingProvider ? undefined : [query],
			queryEmbeddings: this.embeddingProvider ? [await this.embeddingProvider.embedQuery(query)] : undefined,
			nResults: filtered ? topK * 4 : topK,
			where: { status: "pending" },
		});

		const ids = results.ids?.[0] ?? [];
		const documents = results.documents?.[0] ?? [];
		const metadatas = results.metadatas?.[0] ?? [];
		const distances = results.distances?.[0] ?? [];

		const notes: ProposalHit[] = ids.map((id, index) => ({
			...hitlNoteFromRecord(
				id,
				documents[index] ?? "",
				metadatas[index] ?? {},
			),
			distance: distances[index],
		}));
		return filtered ? notes.filter((note) => matchesScope(note.scope, scope)).slice(0, topK) : notes;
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

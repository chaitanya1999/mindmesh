// In-memory stand-ins for Neo4j and the Chroma client, so tests run without databases.
// MemoryGraphStore follows Neo4jGraphStore's rules; FakeChromaClient sits under the real ChromaVectorStore,
// so its document format, HITL listing and metadata deletes are tested as they are.
import type { ChromaClient } from "chromadb";
import type { ChromaConfig } from "../../src/core/contracts/config.ts";
import type { GraphNode, GraphPayload, GraphRelation, GraphSlice, StoredGraph } from "../../src/core/contracts/records.ts";
import { matchesScope, mergeScope, parseScope } from "../../src/core/contracts/scope.ts";
import type { ScopeInput, ScopeKind } from "../../src/core/contracts/scope.ts";
import type { DatabaseInfo, ExpandOptions, ExpandedGraph, GraphStore, GraphStoreCapabilities, PathOptions, QueryRows, ReadOnlyQueryOptions, TextSearchOptions, TypeCount } from "../../src/core/contracts/stores.ts";
import { ChromaVectorStore } from "../../src/adapters/chroma/chromaVectorStore.ts";
import { searchTokens } from "../../src/shared/searchWords.ts";

function httpError(message: string, status: number): Error & { status: number } {
	return Object.assign(new Error(message), { status });
}

function clone<Value>(value: Value): Value {
	return structuredClone(value);
}

// Same rule as Neo4jGraphStore's scope condition.
function inScope(item: { scope?: ScopeInput } | undefined, scope: ScopeInput, kind: ScopeKind = "node"): boolean {
	return matchesScope(item?.scope ?? [], scope, kind);
}

// Test seeds may leave out the fields with defaults.
type SeedNode = Partial<GraphNode> & { id: string };
type SeedRelation = Partial<GraphRelation> & { id: string; sourceId: string; targetId: string };
type ReadQueryHandler = (cypher: string, params: Record<string, unknown>, options: ReadOnlyQueryOptions) => Promise<QueryRows>;

export class MemoryGraphStore implements GraphStore {
	// Like Neo4j by default; a test can switch features off (src/core/contracts/stores.ts).
	capabilities: GraphStoreCapabilities = { cypher: true, paths: true };
	nodes = new Map<string, GraphNode>();
	relations = new Map<string, GraphRelation>();
	clock = 0;
	// Cypher cannot run in memory; tests set it to stand in for Neo4j.
	readQueryHandler: ReadQueryHandler | null = null;

	reset(): void {
		this.nodes = new Map();
		this.relations = new Map();
		this.clock = 0;
		this.readQueryHandler = null;
	}

	now(): string {
		this.clock += 1;
		return new Date(Date.UTC(2026, 0, 1, 0, 0, this.clock)).toISOString();
	}

	// Test setup helper: write nodes and relations directly, bypassing every check.
	seed({ nodes = [], relations = [] }: { nodes?: SeedNode[]; relations?: SeedRelation[] } = {}): void {
		for (const node of nodes) {
			const now = this.now();
			this.nodes.set(node.id, { name: "", label: "", type: "", description: "", scope: [], createdAt: now, updatedAt: now, ...node });
		}
		for (const relation of relations) {
			const now = this.now();
			this.relations.set(relation.id, { relation: "", information: "", description: "", scope: [], createdAt: now, updatedAt: now, ...relation });
		}
	}

	async verifyConnectivity(): Promise<void> {}

	async getExistingNodeIds(nodeIds: string[]): Promise<string[]> {
		return [...new Set(nodeIds)].filter((id) => this.nodes.has(id));
	}

	// One "transaction": work on copies and swap them in only if everything succeeds.
	async applyGraph(payload: GraphPayload): Promise<StoredGraph> {
		const nodes = new Map(this.nodes);
		const relations = new Map(this.relations);
		const storedNodes: GraphNode[] = [];
		const storedRelations: GraphRelation[] = [];
		const deletedNodeIds = new Set<string>();
		const deletedRelationIds = new Set<string>();
		const now = this.now();

		for (const relationDelete of payload.relationDeletes ?? []) {
			relations.delete(relationDelete.id);
			deletedRelationIds.add(relationDelete.id);
		}
		for (const nodeDelete of payload.nodeDeletes ?? []) {
			nodes.delete(nodeDelete.id);
			deletedNodeIds.add(nodeDelete.id);
			for (const [id, relation] of relations) {
				if (relation.sourceId === nodeDelete.id || relation.targetId === nodeDelete.id) {
					relations.delete(id);
					deletedRelationIds.add(id);
				}
			}
		}
		for (const node of payload.nodes ?? []) {
			const existing = nodes.get(node.id);
			const description = String(node.description ?? "").trim();
			const stored = {
				id: node.id,
				label: node.label,
				name: node.name,
				type: node.type,
				description: description || existing?.description || "",
				scope: mergeScope(existing?.scope ?? [], node.scope),
				createdAt: existing?.createdAt ?? now,
				updatedAt: now,
			};
			nodes.set(node.id, stored);
			storedNodes.push(clone(stored));
		}
		for (const relation of payload.relations ?? []) {
			if (!nodes.has(relation.sourceId) || !nodes.has(relation.targetId)) {
				throw httpError(`Relation ${relation.sourceId} -> ${relation.targetId} was not stored: an endpoint node does not exist.`, 409);
			}
			const existing = relations.get(relation.id);
			const information = String(relation.information ?? "").trim();
			const description = String(relation.description ?? "").trim();
			const stored = {
				id: relation.id,
				sourceId: relation.sourceId,
				targetId: relation.targetId,
				relation: relation.relation,
				information: information || existing?.information || "",
				description: description || existing?.description || "",
				scope: mergeScope(existing?.scope ?? [], relation.scope),
				createdAt: existing?.createdAt ?? now,
				updatedAt: now,
			};
			relations.set(relation.id, stored);
			storedRelations.push(clone(stored));
		}

		this.nodes = nodes;
		this.relations = relations;
		return {
			nodes: storedNodes,
			relations: storedRelations,
			deletedNodeIds: [...deletedNodeIds],
			deletedRelationIds: [...deletedRelationIds],
		};
	}

	// Same rules as Neo4jGraphStore.expandFromNodes(): breadth-first, hop distances, filters, node limit.
	async expandFromNodes(nodeIds: string[], depth: number, { direction = "both", relationTypes = [], nodeTypes = [], limit = 2000, scope = "" }: ExpandOptions = {}): Promise<ExpandedGraph> {
		const distances = new Map(nodeIds.filter((id) => this.nodes.has(id)).map((id): [string, number] => [id, 0]));
		let frontier = [...distances.keys()];
		const relationIds = new Set<string>();
		let truncated = false;
		for (let hop = 1; hop <= depth && frontier.length > 0; hop += 1) {
			const next: string[] = [];
			for (const relation of this.relations.values()) {
				if ((relationTypes.length > 0 && !relationTypes.includes(relation.relation)) || !inScope(relation, scope, "relation")) {
					continue;
				}
				const steps: [string, string][] = [];
				if (direction !== "in") {
					steps.push([relation.sourceId, relation.targetId]);
				}
				if (direction !== "out") {
					steps.push([relation.targetId, relation.sourceId]);
				}
				for (const [from, to] of steps) {
					if (!frontier.includes(from) || (nodeTypes.length > 0 && !nodeTypes.includes(this.nodes.get(to)?.type ?? "")) || !inScope(this.nodes.get(to), scope)) {
						continue;
					}
					if (!distances.has(to)) {
						if (distances.size >= limit) {
							truncated = true;
							continue;
						}
						distances.set(to, hop);
						next.push(to);
					}
					relationIds.add(relation.id);
				}
			}
			frontier = next;
		}

		return {
			nodes: [...distances].map(([id, distance]) => ({ ...clone(this.nodes.get(id)!), distance })),
			relations: [...relationIds].map((id) => clone(this.relations.get(id)!)),
			truncated,
		};
	}

	// Shortest paths (in either direction) between two nodes, breadth-first.
	async findPaths(fromId: string, toId: string, { maxDepth = 4, relationTypes = [], limit = 5 }: PathOptions = {}): Promise<GraphSlice[]> {
		if (!this.nodes.has(fromId) || !this.nodes.has(toId)) {
			return [];
		}
		const usable = [...this.relations.values()].filter((relation) => relationTypes.length === 0 || relationTypes.includes(relation.relation));
		type Path = { nodeIds: string[]; relationIds: string[] };
		let paths: Path[] = [{ nodeIds: [fromId], relationIds: [] }];
		for (let length = 1; length <= maxDepth; length += 1) {
			const extended: Path[] = [];
			for (const path of paths) {
				const last = path.nodeIds.at(-1);
				for (const relation of usable) {
					const next = relation.sourceId === last ? relation.targetId : relation.targetId === last ? relation.sourceId : null;
					if (next && !path.nodeIds.includes(next)) {
						extended.push({ nodeIds: [...path.nodeIds, next], relationIds: [...path.relationIds, relation.id] });
					}
				}
			}
			const arrived = extended.filter((path) => path.nodeIds.at(-1) === toId);
			if (arrived.length > 0) {
				return arrived.slice(0, limit).map((path) => ({
					nodes: path.nodeIds.map((id) => clone(this.nodes.get(id)!)),
					relations: path.relationIds.map((id) => clone(this.relations.get(id)!)),
				}));
			}
			paths = extended;
		}
		return [];
	}

	async runReadOnlyQuery(cypher: string, params: Record<string, unknown> = {}, options: ReadOnlyQueryOptions = {}): Promise<QueryRows> {
		if (!this.readQueryHandler) {
			throw httpError("Cypher queries need Neo4j; the in-memory store cannot run them.", 501);
		}
		return this.readQueryHandler(cypher, params, options);
	}

	async getGraphPreview(limit = 150): Promise<GraphSlice> {
		const nodes = [...this.nodes.values()].slice(0, limit);
		const ids = new Set(nodes.map((node) => node.id));
		return {
			nodes: clone(nodes),
			relations: clone([...this.relations.values()].filter((relation) => ids.has(relation.sourceId) && ids.has(relation.targetId))),
		};
	}

	async getGraphSnapshot(limit = 5000): Promise<GraphSlice> {
		return this.getGraphPreview(limit);
	}

	async getRandomNode(): Promise<GraphNode | null> {
		return clone([...this.nodes.values()][0] ?? null);
	}

	async searchNodes(query: string, limit = 20, { type = "", scope = "" }: { type?: string; scope?: ScopeInput } = {}): Promise<GraphNode[]> {
		const text = String(query ?? "").toLowerCase();
		return clone([...this.nodes.values()]
			.filter((node) => (!type || node.type === type) && inScope(node, scope))
			.filter((node) => [node.id, node.label, node.name, node.type, node.description].some((value) => String(value ?? "").toLowerCase().includes(text)))
			.slice(0, limit));
	}

	// Full-text search without BM25's word weights: records with any of the words, those with the most first; a name
	// match counts `nameWeight` times.
	textMatches<Item>(items: Item[], words: string[], limit: number, nameWeight: number, fields: (item: Item) => { names: unknown[]; text: unknown[] }): Item[] {
		return clone(items
			.map((item) => {
				const { names, text } = fields(item);
				const nameTokens = new Set(searchTokens(names.join(" ")));
				const textTokens = new Set(searchTokens(text.join(" ")));
				return { item, score: words.reduce((sum, word) => sum + (nameTokens.has(word) ? nameWeight : 0) + (textTokens.has(word) ? 1 : 0), 0) };
			})
			.filter(({ score }) => score > 0)
			.sort((left, right) => right.score - left.score)
			.slice(0, limit)
			.map(({ item }) => item));
	}

	async textSearchNodes(words: string[], limit: number, { type = "", scope = "", nameWeight = 1 }: TextSearchOptions & { type?: string } = {}): Promise<GraphNode[]> {
		const nodes = [...this.nodes.values()].filter((node) => (!type || node.type === type) && inScope(node, scope));
		return this.textMatches(nodes, words, limit, nameWeight, (node) => ({ names: [node.name, node.label], text: [node.description] }));
	}

	async textSearchRelations(words: string[], limit: number, { relation = "", scope = "", nameWeight = 1 }: TextSearchOptions & { relation?: string } = {}): Promise<GraphRelation[]> {
		const relations = [...this.relations.values()].filter((item) => (!relation || item.relation === relation) && inScope(item, scope, "relation"));
		return this.textMatches(relations, words, limit, nameWeight, (item) => ({
			names: [item.sourceId, item.relation, item.targetId].map((value) => value.replace(/^node:/, "")),
			text: [item.information, item.description],
		}));
	}

	async deleteAllKnowledge(): Promise<{ deletedNodes: number; deletedRelations: number }> {
		const counts = { deletedNodes: this.nodes.size, deletedRelations: this.relations.size };
		this.nodes.clear();
		this.relations.clear();
		return counts;
	}

	// Same contract as Neo4jGraphStore.restoreGraph(): exact fields and timestamps, all or nothing.
	async restoreGraph({ nodes = [], relations = [] }: { nodes?: GraphNode[]; relations?: GraphRelation[] }): Promise<GraphSlice> {
		const now = this.now();
		const storedNodes = nodes.map((node) => ({
			id: node.id,
			label: node.label,
			name: node.name,
			type: node.type,
			description: String(node.description ?? "").trim(),
			scope: parseScope(node.scope),
			createdAt: node.createdAt ?? now,
			updatedAt: node.updatedAt ?? node.createdAt ?? now,
		}));
		const ids = new Set([...this.nodes.keys(), ...storedNodes.map((node) => node.id)]);
		const missing = relations.filter((relation) => !ids.has(relation.sourceId) || !ids.has(relation.targetId));
		if (missing.length > 0) {
			throw httpError(`Only ${relations.length - missing.length} of ${relations.length} relations found their endpoints; nothing was restored.`, 409);
		}
		const storedRelations = relations.map((relation) => ({
			id: relation.id,
			sourceId: relation.sourceId,
			targetId: relation.targetId,
			relation: relation.relation,
			information: String(relation.information ?? "").trim(),
			description: String(relation.description ?? "").trim(),
			scope: parseScope(relation.scope),
			createdAt: relation.createdAt ?? now,
			updatedAt: relation.updatedAt ?? relation.createdAt ?? now,
		}));
		storedNodes.forEach((node) => this.nodes.set(node.id, node));
		storedRelations.forEach((relation) => this.relations.set(relation.id, relation));
		return { nodes: clone(storedNodes), relations: clone(storedRelations) };
	}

	async listIds(): Promise<{ nodeIds: string[]; relationIds: string[] }> {
		return { nodeIds: [...this.nodes.keys()], relationIds: [...this.relations.keys()] };
	}

	async getDatabaseInfo(): Promise<DatabaseInfo> {
		return { name: "Memory", version: "test", edition: "memory", database: "(memory)", nodesOutsideMindMesh: 0, constraints: [], indexes: [] };
	}

	async getNodesByIds(nodeIds: string[]): Promise<GraphNode[]> {
		return clone([...new Set(nodeIds)].map((id) => this.nodes.get(id)).filter((node): node is GraphNode => Boolean(node)));
	}

	async getRelationsByIds(relationIds: string[]): Promise<GraphRelation[]> {
		return clone([...new Set(relationIds)].map((id) => this.relations.get(id)).filter((relation): relation is GraphRelation => Boolean(relation)));
	}

	async countByType(): Promise<{ nodeTypes: TypeCount[]; relationTypes: TypeCount[] }> {
		const count = (values: string[]): TypeCount[] => {
			const counts = new Map<string, number>();
			for (const value of values) {
				counts.set(value ?? "", (counts.get(value ?? "") ?? 0) + 1);
			}
			return [...counts].map(([type, value]) => ({ type, count: value }))
				.sort((left, right) => right.count - left.count || left.type.localeCompare(right.type));
		};
		return {
			nodeTypes: count([...this.nodes.values()].map((node) => node.type)),
			relationTypes: count([...this.relations.values()].map((relation) => relation.relation)),
		};
	}

	async getNode(nodeId: string): Promise<GraphNode | null> {
		return clone(this.nodes.get(nodeId) ?? null);
	}

	async getNodeNeighborhood(nodeId: string, depth = 1): Promise<ExpandedGraph> {
		return this.expandFromNodes([nodeId], depth);
	}

	async getRelationsForNode(nodeId: string): Promise<GraphRelation[]> {
		return clone([...this.relations.values()].filter((relation) => relation.sourceId === nodeId || relation.targetId === nodeId));
	}

	async getRelation(relationId: string): Promise<GraphRelation | null> {
		return clone(this.relations.get(relationId) ?? null);
	}

	async upsertNode(node: GraphNode): Promise<GraphNode> {
		const existing = this.nodes.get(node.id);
		const now = this.now();
		const stored = {
			id: node.id,
			label: String(node.label ?? "").trim(),
			name: String(node.name ?? "").trim(),
			type: String(node.type ?? "").trim(),
			description: String(node.description ?? "").trim(),
			scope: parseScope(node.scope),
			createdAt: existing?.createdAt ?? now,
			updatedAt: now,
		};
		this.nodes.set(node.id, stored);
		return clone(stored);
	}

	async deleteNode(nodeId: string): Promise<{ nodeId: string; relationIds: string[] }> {
		const relationIds: string[] = [];
		for (const [id, relation] of this.relations) {
			if (relation.sourceId === nodeId || relation.targetId === nodeId) {
				this.relations.delete(id);
				relationIds.push(id);
			}
		}
		this.nodes.delete(nodeId);
		return { nodeId, relationIds };
	}

	async upsertRelation(relation: GraphRelation, { replaceId = "" }: { replaceId?: string } = {}): Promise<GraphRelation> {
		if (!this.nodes.has(relation.sourceId) || !this.nodes.has(relation.targetId)) {
			throw httpError("Source or target node was not found.", 404);
		}
		const replaced = [relation.id, replaceId].filter(Boolean).map((id) => this.relations.get(id)).filter((item): item is GraphRelation => Boolean(item));
		const createdAt = replaced.map((item) => item.createdAt).sort()[0] ?? this.now();
		for (const item of replaced) {
			this.relations.delete(item.id);
		}
		const stored = {
			id: relation.id,
			sourceId: relation.sourceId,
			targetId: relation.targetId,
			relation: String(relation.relation ?? "").trim(),
			information: String(relation.information ?? "").trim(),
			description: String(relation.description ?? "").trim(),
			scope: parseScope(relation.scope),
			createdAt,
			updatedAt: this.now(),
		};
		this.relations.set(relation.id, stored);
		return clone(stored);
	}

	async deleteRelation(relationId: string): Promise<{ relationId: string }> {
		if (!this.relations.has(relationId)) {
			throw httpError("Relation was not found.", 404);
		}
		this.relations.delete(relationId);
		return { relationId };
	}

	async close(): Promise<void> {}
}

// The fake Chroma client: just enough of the chromadb API for ChromaVectorStore.
type FakeMetadata = Record<string, unknown>;
type FakeWhere = Record<string, unknown>;
interface FakeRecord {
	id: string;
	document: string;
	metadata: FakeMetadata;
}

function matchesWhere(metadata: FakeMetadata | undefined, where: FakeWhere | undefined): boolean {
	if (!where) {
		return true;
	}
	return Object.entries(where).every(([key, condition]) => {
		if (key === "$or") {
			return (condition as FakeWhere[]).some((part) => matchesWhere(metadata, part));
		}
		if (key === "$and") {
			return (condition as FakeWhere[]).every((part) => matchesWhere(metadata, part));
		}
		if (condition && typeof condition === "object" && "$in" in condition) {
			return (condition as { $in: unknown[] }).$in.includes(metadata?.[key]);
		}
		return metadata?.[key] === condition;
	});
}

class FakeChromaCollection {
	name: string;
	client: FakeChromaClient;
	records = new Map<string, FakeRecord>();

	constructor(name: string, client: FakeChromaClient) {
		this.name = name;
		this.client = client;
	}

	failIfAsked(operation: string): void {
		const failure = this.client.failures[`${this.name}:${operation}`];
		if (failure) {
			throw new Error(failure);
		}
	}

	async upsert({ ids, documents = [], metadatas = [] }: { ids: string[]; documents?: string[]; metadatas?: FakeMetadata[] }): Promise<void> {
		this.failIfAsked("upsert");
		// Like Chroma, an upsert of an existing record merges its metadata keys instead of replacing them.
		ids.forEach((id, index) => {
			const existing = this.records.get(id)?.metadata ?? {};
			this.records.set(id, { id, document: documents[index] ?? "", metadata: { ...clone(existing), ...clone(metadatas[index] ?? {}) } });
		});
	}

	async add(args: { ids: string[]; documents?: string[]; metadatas?: FakeMetadata[] }): Promise<void> {
		await this.upsert(args);
	}

	async get({ ids, where, limit, offset = 0, include }: { ids?: string[]; where?: FakeWhere; limit?: number; offset?: number; include?: string[] } = {}) {
		let records = [...this.records.values()];
		if (ids) {
			records = ids.map((id) => this.records.get(id)).filter((record): record is FakeRecord => Boolean(record));
		}
		records = records.filter((record) => matchesWhere(record.metadata, where)).slice(offset, limit ? offset + limit : undefined);
		const wants = (field: string): boolean => !include || include.includes(field);
		return {
			ids: records.map((record) => record.id),
			documents: wants("documents") ? records.map((record) => record.document) : undefined,
			metadatas: wants("metadatas") ? records.map((record) => clone(record.metadata)) : undefined,
		};
	}

	async delete({ ids, where }: { ids?: string[]; where?: FakeWhere } = {}): Promise<void> {
		this.failIfAsked("delete");
		for (const record of [...this.records.values()]) {
			if ((ids && ids.includes(record.id)) || (!ids && matchesWhere(record.metadata, where))) {
				this.records.delete(record.id);
			}
		}
	}

	// Similarity is not modelled: matching records come back in insertion order.
	async query({ nResults = 10, where }: { nResults?: number; where?: FakeWhere } = {}) {
		const records = [...this.records.values()].filter((record) => matchesWhere(record.metadata, where)).slice(0, nResults);
		return {
			ids: [records.map((record) => record.id)],
			documents: [records.map((record) => record.document)],
			metadatas: [records.map((record) => clone(record.metadata))],
			distances: [records.map(() => 0)],
		};
	}

	async count() {
		return this.records.size;
	}
}

class FakeChromaClient {
	collections = new Map<string, FakeChromaCollection>();
	// "<collection>:<operation>" -> the error message that operation throws
	failures: Record<string, string> = {};

	async getOrCreateCollection({ name }: { name: string }): Promise<FakeChromaCollection> {
		const existing = this.collections.get(name);
		if (existing) {
			return existing;
		}
		const collection = new FakeChromaCollection(name, this);
		this.collections.set(name, collection);
		return collection;
	}

	async deleteCollection({ name }: { name: string }): Promise<void> {
		if (!this.collections.has(name)) {
			const error = new Error(`Collection ${name} does not exist.`);
			error.name = "ChromaNotFoundError";
			throw error;
		}
		this.collections.delete(name);
	}

	async heartbeat(): Promise<void> {}

	async listCollections(): Promise<FakeChromaCollection[]> {
		return [...this.collections.values()];
	}

	async getCollection({ name }: { name: string }): Promise<FakeChromaCollection> {
		const collection = this.collections.get(name);
		if (!collection) {
			const error = new Error(`Collection ${name} does not exist.`);
			error.name = "ChromaNotFoundError";
			throw error;
		}
		return collection;
	}
}

export const TEST_CHROMA_CONFIG: ChromaConfig = {
	path: "http://localhost:1",
	nodeCollection: "test_nodes",
	relationCollection: "test_relations",
	proposalCollection: "test_proposals",
};

// The real ChromaVectorStore over the fake client. `failNext(collection, operation, message)` makes that
// operation throw until `clearFailures()`; `ids(collection)` lists stored record ids.
export type MemoryVectorStore = ChromaVectorStore & {
	reset(): void;
	failNext(collection: string, operation: string, message: string): void;
	clearFailures(): void;
	ids(collection: string): string[];
};

export function createMemoryVectorStore(): MemoryVectorStore {
	const client = new FakeChromaClient();
	const store = Object.assign(new ChromaVectorStore(TEST_CHROMA_CONFIG), {
		reset(): void {
			client.collections.clear();
			client.failures = {};
		},
		failNext(collection: string, operation: string, message: string): void {
			client.failures[`${collection}:${operation}`] = message;
		},
		clearFailures(): void {
			client.failures = {};
		},
		ids(collection: string): string[] {
			return [...(client.collections.get(collection)?.records.keys() ?? [])];
		},
	});
	// Enough of the chromadb client for ChromaVectorStore, not its whole type.
	store.client = client as unknown as ChromaClient;
	return store;
}

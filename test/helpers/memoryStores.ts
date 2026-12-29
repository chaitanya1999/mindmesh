// Stand-ins for the graph and vector databases, so tests run without services: the real SqliteGraphStore in memory, and
// the real ChromaVectorStore on a fake Chroma client, so its document format, HITL listing and metadata deletes are
// tested as they are.
import type { ChromaClient } from "chromadb";
import type { ChromaConfig } from "../../src/core/contracts/config.ts";
import type { GraphNode, GraphRelation } from "../../src/core/contracts/records.ts";
import type { GraphStoreCapabilities, QueryRows, ReadOnlyQueryOptions } from "../../src/core/contracts/stores.ts";
import { ChromaVectorStore } from "../../src/adapters/chroma/chromaVectorStore.ts";
import { SqliteGraphStore } from "../../src/adapters/sqlite/sqliteGraphStore.ts";

function clone<Value>(value: Value): Value {
	return structuredClone(value);
}

// Test seeds may leave out the fields with defaults.
type SeedNode = Partial<GraphNode> & { id: string };
type SeedRelation = Partial<GraphRelation> & { id: string; sourceId: string; targetId: string };
type ReadQueryHandler = (cypher: string, params: Record<string, unknown>, options: ReadOnlyQueryOptions) => Promise<QueryRows>;

export class MemoryGraphStore extends SqliteGraphStore {
	// Every feature by default, Cypher included; a test can switch features off (src/core/contracts/stores.ts).
	override capabilities: GraphStoreCapabilities = { cypher: true, paths: true };
	clock = 0;
	// SQLite cannot run Cypher; tests set it to stand in for Neo4j.
	readQueryHandler: ReadQueryHandler | null = null;

	constructor(options?: { textSearch?: boolean }) {
		super(":memory:", options);
	}

	reset(): void {
		void this.deleteAllKnowledge();
		this.clock = 0;
		this.readQueryHandler = null;
	}

	// One second later on every call, so "earlier" and "later" are certain.
	override now(): string {
		this.clock += 1;
		return new Date(Date.UTC(2026, 0, 1, 0, 0, this.clock)).toISOString();
	}

	// What is stored, by id.
	get nodes(): Map<string, GraphNode> {
		return new Map(this.selectNodes("").map((node) => [node.id, node]));
	}

	get relations(): Map<string, GraphRelation> {
		return new Map(this.selectRelations("").map((relation) => [relation.id, relation]));
	}

	// Test setup helper: writes nodes and relations directly, past HITL and the schema.
	seed({ nodes = [], relations = [] }: { nodes?: SeedNode[]; relations?: SeedRelation[] } = {}): void {
		const stamped = <Item extends object>(item: Item) => {
			const now = this.now();
			return { description: "", scope: [], createdAt: now, updatedAt: now, ...item };
		};
		const seedNodes = nodes.map((node) => stamped({ name: "", label: "", type: "", ...node }));
		const seedRelations = relations.map((relation) => stamped({ relation: "", information: "", ...relation }));
		seedNodes.forEach((node) => this.putNode(node));
		seedRelations.forEach((relation) => this.putRelation(relation));
		this.indexWords({ nodes: seedNodes, relations: seedRelations });
	}

	async runReadOnlyQuery(cypher: string, params: Record<string, unknown> = {}, options: ReadOnlyQueryOptions = {}): Promise<QueryRows> {
		if (!this.readQueryHandler) {
			throw Object.assign(new Error("This test set no readQueryHandler."), { status: 501 });
		}
		return this.readQueryHandler(cypher, params, options);
	}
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

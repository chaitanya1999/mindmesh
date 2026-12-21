// What core expects from the stores. Core services are typed against these interfaces, never against a
// concrete database; an adapter (src/adapters) implements them, and src/bootstrap picks which one runs.

import type {
	GraphNode,
	GraphPayload,
	GraphRelation,
	GraphSlice,
	Proposal,
	ProposalListOptions,
	ProposalPage,
	StoredGraph,
} from "./records.ts";
import type { ScopeInput } from "./scope.ts";

export interface ExpandOptions {
	direction?: "both" | "out" | "in";
	relationTypes?: string[];
	nodeTypes?: string[];
	limit?: number;
	scope?: ScopeInput;
}

export interface PathOptions {
	maxDepth?: number;
	relationTypes?: string[];
	limit?: number;
}

export interface ReadOnlyQueryOptions {
	limit?: number;
	timeoutMs?: number;
}

// Optional features. A store supports one when it declares it here and has its methods; core checks both
// (src/core/capabilities.ts), and the MCP server, the API and the UI offer only what is supported.
export interface GraphStoreCapabilities {
	// runReadOnlyQuery(): read-only Cypher (MCP query_cypher, admin query console).
	cypher?: boolean;
	// findPaths(): shortest paths between two nodes (MCP find_paths).
	paths?: boolean;
}

export interface SearchStoreCapabilities {
	// queryRelations(): relation search by meaning (MCP search_relations).
	relationSearch?: boolean;
	// listCollectionsWithCounts() and queryCollections(): raw index inspection (admin overview and query console).
	vectorInspection?: boolean;
}

// expandFromNodes(): the start nodes (distance 0), every node reached within the depth (with its hop distance),
// the relations traversed, and whether the node limit cut the expansion short.
export interface ExpandedGraph {
	nodes: (GraphNode & { distance: number })[];
	relations: GraphRelation[];
	truncated: boolean;
}

// runReadOnlyQuery(): at most `limit` rows of plain JSON values.
export interface QueryRows {
	columns: string[];
	rows: Record<string, unknown>[];
	truncated: boolean;
}

export interface TypeCount {
	type: string;
	count: number;
}

// Facts about the database for the admin overview; each store reports what it knows.
export interface DatabaseInfo {
	name?: string;
	version?: string;
	edition?: string;
	database?: string;
	nodesOutsideMindMesh?: number;
	constraints?: Record<string, unknown>[];
	indexes?: Record<string, unknown>[];
}

// The graph: the source of truth for nodes and relations.
export interface GraphStore {
	readonly capabilities: GraphStoreCapabilities;
	verifyConnectivity(): Promise<void>;
	// Deletes and upserts in one transaction; returns the stored records and the deleted ids.
	applyGraph(graphPayload: GraphPayload): Promise<StoredGraph>;
	getExistingNodeIds(nodeIds: string[]): Promise<string[]>;
	getNodesByIds(nodeIds: string[]): Promise<GraphNode[]>;
	getRelationsByIds(relationIds: string[]): Promise<GraphRelation[]>;
	countByType(): Promise<{ nodeTypes: TypeCount[]; relationTypes: TypeCount[] }>;
	expandFromNodes(nodeIds: string[], depth: number, options?: ExpandOptions): Promise<ExpandedGraph>;
	// Capability "paths". Each path lists its nodes and relations in order.
	findPaths?(fromId: string, toId: string, options?: PathOptions): Promise<GraphSlice[]>;
	// Capability "cypher". Enforces read-only itself.
	runReadOnlyQuery?(query: string, params?: Record<string, unknown>, options?: ReadOnlyQueryOptions): Promise<QueryRows>;
	getGraphPreview(limit?: number): Promise<GraphSlice>;
	getGraphSnapshot(limit?: number): Promise<GraphSlice>;
	getRandomNode(): Promise<GraphNode | null>;
	searchNodes(query: string, limit?: number, options?: { type?: string; scope?: ScopeInput }): Promise<GraphNode[]>;
	getNode(nodeId: string): Promise<GraphNode | null>;
	getNodeNeighborhood(nodeId: string, depth?: number): Promise<ExpandedGraph>;
	getRelationsForNode(nodeId: string): Promise<GraphRelation[]>;
	getRelation(relationId: string): Promise<GraphRelation | null>;
	upsertNode(node: GraphNode): Promise<GraphNode>;
	// Returns the ids of the relations deleted with the node.
	deleteNode(nodeId: string): Promise<{ nodeId: string; relationIds: string[] }>;
	upsertRelation(relation: GraphRelation, options?: { replaceId?: string }): Promise<GraphRelation>;
	deleteRelation(relationId: string): Promise<{ relationId: string }>;
	// Maintenance (admin panel and CLIs).
	deleteAllKnowledge(): Promise<{ deletedNodes: number; deletedRelations: number }>;
	// Writes a backup into the emptied graph; returns what was stored.
	restoreGraph(graph: { nodes?: GraphNode[]; relations?: GraphRelation[] }): Promise<GraphSlice>;
	listIds(): Promise<{ nodeIds: string[]; relationIds: string[] }>;
	getDatabaseInfo(): Promise<DatabaseInfo>;
	close(): Promise<void>;
}

// A search result: the record id, the indexed document and metadata, and the distance to the query (smaller is
// closer).
export interface IndexHit {
	id: string;
	document?: string | null;
	metadata: Record<string, unknown>;
	distance?: number | null;
}

// One collection of the search index, for the admin overview.
export interface CollectionInfo {
	name: string;
	count: number;
	role: string;
}

// Admin vector match: the hits of one collection, or why it could not be queried.
export interface CollectionMatches {
	collection: string;
	role?: string;
	matches?: IndexHit[];
	error?: string;
}

// Finds entry points by meaning: the node and relation search index, derived from the graph and rebuildable.
export interface SearchStore {
	readonly capabilities: SearchStoreCapabilities;
	verifyConnectivity(): Promise<void>;
	// Releases connections, for stores that hold any.
	close?(): Promise<void>;
	upsertGraphIndex(graph: GraphSlice): Promise<void>;
	upsertNode(node: GraphNode): Promise<void>;
	upsertRelation(relation: GraphRelation): Promise<void>;
	deleteNodes(nodeIds: string[]): Promise<void>;
	deleteRelations(relationIds: string[]): Promise<void>;
	deleteRelationsForNodes(nodeIds: string[]): Promise<void>;
	queryNodes(query: string, topK: number, options?: { type?: string; scope?: ScopeInput }): Promise<IndexHit[]>;
	// Capability "relationSearch".
	queryRelations?(query: string, topK: number, options?: { relation?: string; scope?: ScopeInput }): Promise<IndexHit[]>;
	// Node and relation ids in the index (admin consistency check).
	listIndexIds(): Promise<{ nodeIds: string[]; relationIds: string[] }>;
	// Drops only the node and relation index (kg:reindex-vectors); returns the names of the dropped collections.
	clearGraphIndex(): Promise<string[]>;
	// Capability "vectorInspection".
	listCollectionsWithCounts?(): Promise<CollectionInfo[]>;
	queryCollections?(names: string[], query: string, topK?: number): Promise<CollectionMatches[]>;
}

// What upsertHitlNote() reports back (the debug log shows it).
export interface ProposalReceipt {
	id: string;
	collection: string;
	document: string;
	metadata: Record<string, unknown>;
}

// A proposal found by meaning, with its distance to the query.
export type ProposalHit = Proposal & { distance?: number | null };

// HITL proposals. Not derived from anything: they live only here.
export interface ProposalStore {
	upsertHitlNote(note: Proposal): Promise<ProposalReceipt>;
	// Sorted by createdAt across all matching notes before the page is cut; limit 0 returns all.
	listHitlNotePage(options?: ProposalListOptions): Promise<ProposalPage>;
	listHitlNotes(options?: ProposalListOptions): Promise<Proposal[]>;
	getHitlNote(id: string): Promise<Proposal | null>;
	deleteHitlNotes(ids: string[]): Promise<void>;
	queryHitlNotes(query: string, topK: number, options?: { scope?: ScopeInput }): Promise<ProposalHit[]>;
	// Deletes every proposal (admin wipe); returns the names of the dropped collections.
	clearHitlCollection(): Promise<string[]>;
}

// Today one adapter (Chroma) serves both; the SQLite proposal store will split them.
export type VectorStore = SearchStore & ProposalStore;

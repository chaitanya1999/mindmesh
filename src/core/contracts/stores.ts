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

// The graph: the source of truth for nodes and relations.
export interface GraphStore {
	verifyConnectivity(): Promise<unknown>;
	// Deletes and upserts in one transaction; returns the stored records and the deleted ids.
	applyGraph(graphPayload: GraphPayload): Promise<StoredGraph>;
	getExistingNodeIds(nodeIds: string[]): Promise<string[]>;
	getNodesByIds(nodeIds: string[]): Promise<GraphNode[]>;
	getRelationsByIds(relationIds: string[]): Promise<GraphRelation[]>;
	countByType(): Promise<unknown>;
	expandFromNodes(nodeIds: string[], depth: number, options?: ExpandOptions): Promise<GraphSlice>;
	findPaths(fromId: string, toId: string, options?: PathOptions): Promise<unknown>;
	// Enforces read-only itself; used by the query_cypher tool and the admin query console.
	runReadOnlyQuery(query: string, params?: Record<string, unknown>, options?: ReadOnlyQueryOptions): Promise<unknown>;
	getGraphPreview(limit?: number): Promise<GraphSlice>;
	getGraphSnapshot(limit?: number): Promise<GraphSlice>;
	getRandomNode(): Promise<GraphNode | null>;
	searchNodes(query: string, limit?: number, options?: { type?: string; scope?: ScopeInput }): Promise<GraphNode[]>;
	getNode(nodeId: string): Promise<GraphNode | null>;
	getNodeNeighborhood(nodeId: string, depth?: number): Promise<GraphSlice>;
	getRelationsForNode(nodeId: string): Promise<GraphRelation[]>;
	getRelation(relationId: string): Promise<GraphRelation | null>;
	upsertNode(node: GraphNode): Promise<GraphNode>;
	deleteNode(nodeId: string): Promise<unknown>;
	upsertRelation(relation: GraphRelation, options?: { replaceId?: string }): Promise<GraphRelation>;
	deleteRelation(relationId: string): Promise<unknown>;
	// Maintenance (admin panel and CLIs).
	deleteAllKnowledge(): Promise<unknown>;
	restoreGraph(graph: { nodes?: GraphNode[]; relations?: GraphRelation[] }): Promise<unknown>;
	listIds(): Promise<unknown>;
	getDatabaseInfo(): Promise<unknown>;
	close(): Promise<void>;
}

export interface SearchHit<T> {
	id: string;
	score?: number;
	record?: T;
	[key: string]: unknown;
}

// Finds entry points by meaning: the node and relation search index, derived from the graph and rebuildable.
export interface SearchStore {
	verifyConnectivity(): Promise<unknown>;
	upsertGraphIndex(graphPayload: GraphPayload | StoredGraph): Promise<unknown>;
	upsertNode(node: GraphNode): Promise<unknown>;
	upsertRelation(relation: GraphRelation): Promise<unknown>;
	deleteNodes(nodeIds: string[]): Promise<unknown>;
	deleteRelations(relationIds: string[]): Promise<unknown>;
	deleteRelationsForNodes(nodeIds: string[]): Promise<unknown>;
	queryNodes(query: string, topK: number, options?: { type?: string; scope?: ScopeInput }): Promise<unknown>;
	queryRelations(query: string, topK: number, options?: { relation?: string; scope?: ScopeInput }): Promise<unknown>;
	// Drops only the node and relation index (kg:reindex-vectors).
	clearGraphIndex(): Promise<unknown>;
}

// HITL proposals. Not derived from anything: they live only here.
export interface ProposalStore {
	upsertHitlNote(note: Proposal): Promise<unknown>;
	// Sorted by createdAt across all matching notes before the page is cut; limit 0 returns all.
	listHitlNotePage(options?: ProposalListOptions): Promise<ProposalPage>;
	listHitlNotes(options?: ProposalListOptions): Promise<Proposal[]>;
	getHitlNote(id: string): Promise<Proposal | null>;
	deleteHitlNotes(ids: string[]): Promise<unknown>;
	queryHitlNotes(query: string, topK: number, options?: { scope?: ScopeInput }): Promise<unknown>;
}

// Today one adapter (Chroma) serves both; the SQLite proposal store will split them.
export type VectorStore = SearchStore & ProposalStore;

// The records MindMesh stores and passes between core and the adapters. Ids are canonical and shared by every
// store: "node:<name>" for nodes, "rel:<hash of source:relation:target>" for relations.

import type { Scope } from "./scope.ts";

// `metadata` holds the HITL review signals (AMBIGUITY: / CONTRADICTION:) of an extracted record. It exists only in
// proposals; stores never persist it.
export interface GraphNode {
	id: string;
	name: string;
	label: string;
	type: string;
	description: string;
	scope: Scope;
	createdAt?: string;
	updatedAt?: string;
	metadata?: string;
}

export interface GraphRelation {
	id: string;
	sourceId: string;
	targetId: string;
	relation: string;
	information: string;
	description: string;
	scope: Scope;
	createdAt?: string;
	updatedAt?: string;
	metadata?: string;
}

export interface NodeDelete {
	id: string;
	name?: string;
	reason?: string;
	metadata?: string;
}

export interface RelationDelete {
	id: string;
	sourceId?: string;
	targetId?: string;
	relation?: string;
	reason?: string;
	metadata?: string;
}

export interface TypeSuggestion {
	name: string;
	description?: string;
	reason?: string;
}

// A schema finding in a proposal: an unknown type, a scope problem, a missing name prefix, a relation endpoint
// that does not exist. It blocks approval until the reviewer fixes the record or the schema.
export interface SchemaViolation {
	kind: string;
	value: string;
	message: string;
	record: Record<string, unknown>;
}

export interface SchemaSuggestions {
	nodeTypes: TypeSuggestion[];
	relationshipTypes: TypeSuggestion[];
}

// What extraction produces and approval applies (normalizeGraphPayload()). Review signals and schema findings
// live only in proposals; stores never persist them.
export interface GraphPayload {
	nodes: GraphNode[];
	relations: GraphRelation[];
	nodeDeletes: NodeDelete[];
	relationDeletes: RelationDelete[];
	schemaSuggestions?: SchemaSuggestions;
	schemaViolations?: SchemaViolation[];
	schemaWarnings?: string[];
	scopeDropped?: boolean;
}

// What a graph store returns from applyGraph(): the records as stored and the ids it deleted.
export interface StoredGraph {
	nodes: GraphNode[];
	relations: GraphRelation[];
	deletedNodeIds: string[];
	deletedRelationIds: string[];
}

export interface GraphSlice {
	nodes: GraphNode[];
	relations: GraphRelation[];
}

// A HITL proposal ("note") as the proposal store keeps it.
export interface Proposal {
	id: string;
	status: string;
	userName: string;
	userInput: string;
	llmResponse: string;
	source?: string;
	scope?: string;
	reviewerNotes?: string;
	createdAt: string;
	regenerated?: boolean;
	regeneratedAt?: string;
	regeneratedBy?: string;
	regenerationOrigin?: string;
	nodeCount?: number;
	relationCount?: number;
	nodeDeleteCount?: number;
	relationDeleteCount?: number;
	schemaSuggestionCount?: number;
	ambiguityCount?: number;
	contradictionCount?: number;
}

// Which searches found a hit: the search by words (BM25), the search by meaning (vectors), or both.
export type MatchedBy = "text" | "meaning";

// A proposal found by a search. `distance` is null when only the search by words found it.
export type ProposalHit = Proposal & { distance?: number | null; matchedBy?: MatchedBy[] };

export interface ProposalPage {
	notes: Proposal[];
	total: number;
}

export interface ProposalListOptions {
	status?: string;
	limit?: number;
	offset?: number;
	order?: "oldest" | "newest";
}

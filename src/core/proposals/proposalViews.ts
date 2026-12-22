import type { GraphNode, GraphRelation } from "../contracts/records.ts";
import { matchesScope, parseScope } from "../contracts/scope.ts";
import type { ScopeInput } from "../contracts/scope.ts";
import type { NormalizedPayload } from "../ingestion/graphPayload.ts";

// How proposals are shown to reviewers and agents: list items and their filters, the parsed records next to
// the pipe text, and the changes a proposal would make to one node. HitlService builds them.

// The structured form of a proposal, returned next to its pipe-delimited text.
export type ProposalRecords = Pick<NormalizedPayload, "nodes" | "relations" | "nodeDeletes" | "relationDeletes" | "schemaSuggestions" | "schemaViolations" | "schemaWarnings">;

// List filters. signal: "ambiguity" | "contradiction"; operation: "create" | "update" | "delete";
// author / source: case-insensitive exact match; scope: a scope filter value.
export interface ProposalFilter {
	signal?: string;
	operation?: string;
	author?: string;
	source?: string;
	scope?: ScopeInput;
}

export interface ProposalSummary {
	id: string;
	status: string;
	userName: string;
	ingestedBy: string;
	source?: string;
	scope: string;
	createdAt: string;
	inputPreview?: string;
	llmPreview?: string;
	nodeCount?: number;
	relationCount?: number;
	nodeDeleteCount?: number;
	relationDeleteCount?: number;
	schemaSuggestionCount?: number;
	ambiguityCount: number;
	contradictionCount: number;
	reviewerNotes: string;
	regenerated: boolean;
	regeneratedBy: string;
	regeneratedAt: string;
	regenerationOrigin: string;
}

export type ProposalListItem = ProposalSummary & { llmResponse: string; records: ProposalRecords | null };

export function countSchemaSuggestions(schemaSuggestions: { nodeTypes?: unknown[]; relationshipTypes?: unknown[] } = {}): number {
	return (schemaSuggestions.nodeTypes?.length ?? 0) + (schemaSuggestions.relationshipTypes?.length ?? 0);
}

export function proposalRecords(graphPayload: NormalizedPayload): ProposalRecords {
	return {
		nodes: graphPayload.nodes,
		relations: graphPayload.relations,
		nodeDeletes: graphPayload.nodeDeletes,
		relationDeletes: graphPayload.relationDeletes,
		schemaSuggestions: graphPayload.schemaSuggestions,
		schemaViolations: graphPayload.schemaViolations ?? [],
		schemaWarnings: graphPayload.schemaWarnings ?? [],
	};
}

export function nodeFields(node: Pick<GraphNode, "name" | "label" | "type" | "description" | "scope">) {
	return { name: node.name, label: node.label, type: node.type, description: node.description ?? "", scope: parseScope(node.scope) };
}

export function relationFields(relation: Pick<GraphRelation, "relation" | "sourceId" | "targetId"> & { information?: string; description?: string; scope?: ScopeInput }) {
	return {
		relation: relation.relation,
		sourceId: relation.sourceId,
		targetId: relation.targetId,
		information: relation.information ?? "",
		description: relation.description ?? "",
		scope: parseScope(relation.scope),
	};
}

// The records of a proposal that would touch one node: its own records and relations that use it.
export function changesTouchingNode(graphPayload: NormalizedPayload, nodeId: string) {
	const touches = (relation: { sourceId: string; targetId: string }): boolean => relation.sourceId === nodeId || relation.targetId === nodeId;
	return [
		...graphPayload.nodes.filter((node) => node.id === nodeId).map((node) => ({ kind: "node", operation: node.operation, proposed: nodeFields(node) })),
		...graphPayload.nodeDeletes.filter((node) => node.id === nodeId).map(() => ({ kind: "node", operation: "delete" })),
		...graphPayload.relations.filter(touches).map((relation) => ({ kind: "relation", operation: relation.operation, id: relation.id, proposed: relationFields(relation) })),
		...graphPayload.relationDeletes.filter(touches).map((relation) => ({ kind: "relation", operation: "delete", id: relation.id, proposed: relationFields(relation) })),
	];
}

// List filters. signal: "ambiguity" | "contradiction"; operation: "create" | "update" | "delete";
// author / source: case-insensitive exact match. scope: the proposal's ingest scope matches like a node scope
// (a dimension it does not name matches).
export function matchesProposalFilter(item: ProposalListItem, { signal, operation, author, source, scope }: ProposalFilter): boolean {
	if (signal === "ambiguity" && !(item.ambiguityCount > 0)) {
		return false;
	}
	if (signal === "contradiction" && !(item.contradictionCount > 0)) {
		return false;
	}
	if (operation) {
		const records = item.records ?? { nodes: [], relations: [], nodeDeletes: [], relationDeletes: [] } as Pick<ProposalRecords, "nodes" | "relations" | "nodeDeletes" | "relationDeletes">;
		const upserts = [...records.nodes, ...records.relations];
		const found = operation === "delete"
			? records.nodeDeletes.length + records.relationDeletes.length > 0
			// Legacy NODE / RELATION records parse as "upsert"; they count as creates.
			: upserts.some((record) => (record.operation === "upsert" ? "create" : record.operation) === operation);
		if (!found) {
			return false;
		}
	}
	const same = (left: unknown, right: unknown): boolean => String(left ?? "").toLowerCase() === String(right ?? "").toLowerCase();
	if (author && !same(item.userName, author)) {
		return false;
	}
	if (source && !same(item.source, source)) {
		return false;
	}
	if (scope && !matchesScope(item.scope, scope)) {
		return false;
	}

	return true;
}

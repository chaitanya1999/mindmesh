import type { GraphNode, GraphRelation, Proposal } from "../contracts/records.ts";
import { mergeScope } from "../contracts/scope.ts";
import type { Scope, ScopeInput } from "../contracts/scope.ts";
import { labelFromName } from "../graph/graphIdentity.ts";
import type { NormalizedPayload } from "../ingestion/graphPayload.ts";

// Graph previews: approved records with the pending proposals merged over them. Placeholder endpoints and
// pending deletes may lack fields, so everything but the id is optional.
interface PendingFields {
	pendingHitl?: boolean;
	pendingOperation?: string;
	hitlNoteId?: string;
	ingestedBy?: string;
	metadata?: string;
	operation?: string;
}
type PreviewNode = Partial<GraphNode> & { id: string } & PendingFields & { approved?: PreviewNode | undefined };
type PreviewRelation = Partial<GraphRelation> & { id: string } & PendingFields & { approved?: PreviewRelation | undefined };
export interface PreviewGraph {
	nodes: PreviewNode[];
	relations: PreviewRelation[];
}

// Graph previews: a proposal merged over the approved graph, with markers for the review UI.

function pendingMarker(note: Proposal, operation: string | undefined): PendingFields {
	return {
		pendingHitl: true,
		pendingOperation: operation || "upsert",
		hitlNoteId: note.id,
		ingestedBy: note.userName,
	};
}

// The approved DB version of a graph item, kept so reviewers can compare it with the pending proposal.
function approvedSnapshot<Item extends { pendingHitl?: boolean; approved?: Item | undefined }>(existing: Item | undefined): Item | undefined {
	if (!existing) {
		return undefined;
	}

	return existing.pendingHitl ? existing.approved : existing;
}

// Dimensions a proposal does not state keep their stored values, so the preview shows the scope after approval.
function previewScope(item: { scope?: ScopeInput }, existing: { scope?: ScopeInput } | undefined): Scope {
	return mergeScope(existing?.scope, item.scope);
}

function mergePendingNode(nodeMap: Map<string, PreviewNode>, node: PreviewNode, note: Proposal, operation: string | undefined): void {
	const existing = nodeMap.get(node.id);
	nodeMap.set(node.id, {
		...(existing ?? {}),
		...node,
		scope: previewScope(node, existing),
		...pendingMarker(note, operation || node.operation),
		approved: approvedSnapshot(existing),
	});
}

function mergePendingRelation(relationMap: Map<string, PreviewRelation>, relation: PreviewRelation, note: Proposal, operation: string | undefined): void {
	const existing = relationMap.get(relation.id);
	relationMap.set(relation.id, {
		...(existing ?? {}),
		...relation,
		scope: previewScope(relation, existing),
		...pendingMarker(note, operation || relation.operation),
		approved: approvedSnapshot(existing),
	});
}

function ensurePendingEndpointNode(nodeMap: Map<string, PreviewNode>, nodeId: string | undefined, note: Proposal): void {
	if (!nodeId || nodeMap.has(nodeId)) {
		return;
	}

	const name = String(nodeId).replace(/^node:/, "");
	nodeMap.set(nodeId, {
		id: nodeId,
		name,
		label: labelFromName(name),
		type: "",
		description: "",
		...pendingMarker(note, "placeholder"),
	});
}

export function mergeHitlPayloadIntoGraph(baseGraph: PreviewGraph, note: Proposal, graphPayload: NormalizedPayload): PreviewGraph {
	const nodeMap = new Map(baseGraph.nodes.map((node) => [node.id, node]));
	const relationMap = new Map(baseGraph.relations.map((relation) => [relation.id, relation]));

	for (const node of graphPayload.nodes) {
		mergePendingNode(nodeMap, node, note, node.operation);
	}

	for (const nodeDelete of graphPayload.nodeDeletes) {
		const existingNode = nodeMap.get(nodeDelete.id);
		mergePendingNode(nodeMap, existingNode ? {
			...existingNode,
			metadata: nodeDelete.metadata || existingNode.metadata || "",
		} : {
			id: nodeDelete.id,
			name: nodeDelete.name,
			label: labelFromName(nodeDelete.name),
			type: "",
			description: "",
			metadata: nodeDelete.metadata || "",
		}, note, "delete");
	}

	for (const relation of graphPayload.relations) {
		ensurePendingEndpointNode(nodeMap, relation.sourceId, note);
		ensurePendingEndpointNode(nodeMap, relation.targetId, note);
		mergePendingRelation(relationMap, relation, note, relation.operation);
	}

	for (const relationDelete of graphPayload.relationDeletes) {
		ensurePendingEndpointNode(nodeMap, relationDelete.sourceId, note);
		ensurePendingEndpointNode(nodeMap, relationDelete.targetId, note);
		const existingRelation = relationMap.get(relationDelete.id);
		mergePendingRelation(relationMap, existingRelation ? {
			...existingRelation,
			...relationDelete,
			metadata: relationDelete.metadata || existingRelation.metadata || "",
		} : relationDelete, note, "delete");
	}

	return {
		nodes: [...nodeMap.values()],
		relations: [...relationMap.values()],
	};
}

// Readable source -> relation -> target rows for API responses.
export function buildTriplets(graph: { nodes: { id: string; label?: string }[]; relations: (Pick<GraphRelation, "sourceId" | "targetId" | "relation"> & { information?: string })[] }) {
	const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));

	return graph.relations.map((relation) => {
		const source = nodeById.get(relation.sourceId);
		const target = nodeById.get(relation.targetId);

		return {
			sourceId: relation.sourceId,
			sourceLabel: source?.label ?? relation.sourceId,
			relation: relation.relation,
			targetId: relation.targetId,
			targetLabel: target?.label ?? relation.targetId,
			information: relation.information ?? "",
		};
	});
}

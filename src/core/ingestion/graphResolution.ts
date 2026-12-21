// Checks a normalized payload against the graph. normalizeGraphPayload() sees only the payload and the
// schema; this step knows which nodes already exist, so it enforces the rules that need the graph:
// - a relation never creates a node: each endpoint must have a node record in the payload or already
//   exist in the graph (and must not be deleted by the same payload);
// - an endpoint that already exists is only a reference and is never written;
// - NODE_CREATE for a node that already exists is applied as NODE_UPDATE and flagged for review;
// - a record that replaces a non-empty scope dimension of an existing node is flagged for review (dimensions
//   the record does not state are kept);
// - with an ingest scope, a record that touches an existing node scoped outside it in a dimension the ingest
//   scope names (a node record, or a relation using it as an endpoint) is flagged for review;
// - a new node whose name lacks its type's name prefix (marked by normalizeGraphPayload()) is a schema violation;
//   existing nodes keep their names, so they are never checked.

import type { GraphNode, GraphRelation, SchemaViolation } from "../contracts/records.ts";
import { formatScope, matchesScope, parseScope, scopeByDimension, scopeEnabled } from "../contracts/scope.ts";
import type { GraphStore } from "../contracts/stores.ts";

// Normalized payloads (normalizeGraphPayload()) and stored proposals both pass through here; operation, review
// signals and the name-prefix mark are optional because reviewer edits may leave them out.
type ResolvableNode = GraphNode & { operation?: string; missingNamePrefix?: string };
type ResolvableRelation = GraphRelation & { operation?: string };

export interface ResolvablePayload {
	nodes?: ResolvableNode[];
	relations?: ResolvableRelation[];
	nodeDeletes?: { id: string }[];
	schemaViolations?: SchemaViolation[];
	schemaWarnings?: string[];
}

export interface ResolvedPayload<Payload extends ResolvablePayload> {
	changed: boolean;
	graphPayload: Payload & {
		nodes: NonNullable<Payload["nodes"]>;
		relations: NonNullable<Payload["relations"]>;
		schemaViolations: SchemaViolation[];
		schemaWarnings: string[];
	};
}

function graphNameFromId(value: unknown): string {
	return String(value ?? "").replace(/^node:/i, "");
}

function appendSignal(metadata: string | undefined, signal: string): string {
	const text = String(metadata ?? "").trim();
	if (text.includes(signal)) {
		return text;
	}

	return text ? `${text}; ${signal}` : signal;
}

// `scope`: the ingest scope of the extraction ("" when there is none, for example at approval time).
export async function resolveGraphPayload<Payload extends ResolvablePayload>(
	graphPayload: Payload,
	graphStore: Pick<GraphStore, "getExistingNodeIds"> & Partial<Pick<GraphStore, "getNodesByIds">>,
	{ scope = "" }: { scope?: string } = {},
): Promise<ResolvedPayload<Payload>> {
	if (typeof graphStore?.getExistingNodeIds !== "function") {
		throw new Error("The configured graph store cannot check which nodes exist.");
	}

	const payloadNodes: ResolvableNode[] = graphPayload.nodes ?? [];
	const payloadRelations: ResolvableRelation[] = graphPayload.relations ?? [];
	const payloadNodeIds = new Set(payloadNodes.map((node) => node.id));
	const deletedNodeIds = new Set((graphPayload.nodeDeletes ?? []).map((nodeDelete) => nodeDelete.id));
	const endpointIds = payloadRelations.flatMap((relation) => [relation.sourceId, relation.targetId]);
	const lookupIds = [...new Set([...payloadNodeIds, ...endpointIds])].filter(Boolean);
	const existingNodeIds = new Set(lookupIds.length > 0 ? await graphStore.getExistingNodeIds(lookupIds) : []);
	// Stored node scopes are needed for the scope checks only when node scopes are in use.
	const ingestScope = scopeEnabled("node") ? formatScope(scope) : "";
	const checksScopes = scopeEnabled("node") && (Boolean(ingestScope) || payloadNodes.some((node) => parseScope(node.scope).length > 0));
	const existingIds = [...existingNodeIds];
	const storedScopes = new Map<string, string>(checksScopes && existingIds.length > 0 && typeof graphStore.getNodesByIds === "function"
		? (await graphStore.getNodesByIds(existingIds)).map((node): [string, string] => [node.id, formatScope(node.scope)])
		: []);
	// A stored scope that the ingest scope does not match (a dimension the node does not state always matches).
	const outsideScope = (nodeId: string): boolean => {
		const stored = storedScopes.get(nodeId);
		return Boolean(ingestScope && stored && !matchesScope(stored, ingestScope));
	};
	let changed = false;
	const violations: SchemaViolation[] = [];

	const nodes = payloadNodes.map((node) => {
		let next = node;
		if (node.operation === "create" && existingNodeIds.has(node.id)) {
			next = {
				...next,
				operation: "update",
				metadata: appendSignal(next.metadata, `AMBIGUITY: "${node.name}" already exists in the graph, so NODE_CREATE is applied as NODE_UPDATE. Confirm it is the same entity.`),
			};
		}
		const storedScope = storedScopes.get(node.id);
		const storedDimensions = scopeByDimension(storedScope);
		for (const [dimension, values] of scopeByDimension(node.scope)) {
			const before = storedDimensions.get(dimension) ?? [];
			if (before.length > 0 && before.join(",") !== values.join(",")) {
				next = {
					...next,
					metadata: appendSignal(next.metadata, `AMBIGUITY: ${dimension || "scope"} of "${node.name}" changes from ${before.join(",")} to ${values.join(",")}. Confirm the new scope.`),
				};
			}
		}
		if (outsideScope(node.id)) {
			next = {
				...next,
				metadata: appendSignal(next.metadata, `AMBIGUITY: "${node.name}" is scoped ${storedScope}, outside this input's scope ${ingestScope}. Confirm the change belongs to it.`),
			};
		}
		if (node.missingNamePrefix && !existingNodeIds.has(node.id)) {
			const suggested = `${node.missingNamePrefix}${node.name}`;
			violations.push({
				kind: "namePrefix",
				value: node.name,
				message: `New node "${node.name}" of type ${node.type} must have a name starting with "${node.missingNamePrefix}" (for example ${suggested}).`,
				record: { name: node.name, label: node.label, type: node.type },
			});
			next = {
				...next,
				metadata: appendSignal(next.metadata, `AMBIGUITY: new ${node.type} node "${node.name}" lacks the name prefix ${node.missingNamePrefix}; rename it to ${suggested}.`),
			};
		}
		if (next !== node) {
			changed = true;
		}
		return next;
	});

	const relations = payloadRelations.map((relation) => {
		const problems: string[] = [];
		for (const endpointId of [relation.sourceId, relation.targetId]) {
			const name = graphNameFromId(endpointId);
			if (deletedNodeIds.has(endpointId)) {
				problems.push(`node "${name}" is deleted by this proposal`);
			} else if (!payloadNodeIds.has(endpointId) && !existingNodeIds.has(endpointId)) {
				problems.push(`node "${name}" does not exist`);
			}
		}

		if (problems.length === 0) {
			const outside = [relation.sourceId, relation.targetId].filter(outsideScope);
			if (outside.length === 0) {
				return relation;
			}
			changed = true;
			const names = outside.map((id) => `"${graphNameFromId(id)}" (scoped ${storedScopes.get(id)})`).join(" and ");
			return {
				...relation,
				metadata: appendSignal(relation.metadata, `AMBIGUITY: this relation uses ${names}, outside this input's scope ${ingestScope}. Confirm it.`),
			};
		}

		const sourceName = graphNameFromId(relation.sourceId);
		const targetName = graphNameFromId(relation.targetId);
		const message = `Relation "${sourceName}" -> "${targetName}": ${problems.join(" and ")}. Relations never create nodes; add a NODE_CREATE record or use an existing node name.`;
		violations.push({
			kind: "relationEndpoint",
			value: relation.id,
			message,
			record: { sourceName, targetName, relation: relation.relation },
		});
		changed = true;
		return {
			...relation,
			metadata: appendSignal(relation.metadata, `AMBIGUITY: ${problems.join(" and ")}.`),
		};
	});

	return {
		changed,
		graphPayload: {
			...graphPayload,
			nodes: nodes as NonNullable<Payload["nodes"]>,
			relations: relations as NonNullable<Payload["relations"]>,
			schemaViolations: [...(graphPayload.schemaViolations ?? []), ...violations],
			schemaWarnings: [...new Set([...(graphPayload.schemaWarnings ?? []), ...violations.map((violation) => violation.message)])],
		},
	};
}

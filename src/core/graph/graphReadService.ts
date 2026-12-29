import { toSnakeCase } from "../../shared/text.ts";
import { formatFieldGuidance, loadGraphSchema } from "../schema/graphSchema.ts";
import type { SchemaSource } from "../schema/graphSchema.ts";
import { normalizeScopeFilter, scopeDimensions } from "../contracts/scope.ts";
import type { Scope, ScopeInput } from "../contracts/scope.ts";
import type { GraphNode, GraphRelation, GraphSlice } from "../contracts/records.ts";
import type { ExpandOptions, GraphStore, QueryRows, SearchStore } from "../contracts/stores.ts";
import type { GraphSearch } from "../search/graphSearch.ts";
import { requireCapability, storeCapabilities } from "../capabilities.ts";
import type { Capabilities } from "../capabilities.ts";
import { nodeIdFromReference } from "./graphIdentity.ts";
import { httpError } from "../../shared/httpError.ts";

// Read-only views of the approved graph for agents (MCP). GraphSearch finds candidates; the records returned are
// always read from the graph store, the source of truth. Pending proposals are HitlService's business.

const MAX_LIMIT = 50;
const QUERY_TIMEOUT_MS = 10000;

// "Booking Screen -[uses]-> Permit API <-[calls]- Onboarding Flow": direction as stored, labels for readability.
function pathSummary(path: GraphSlice): string {
	let text = path.nodes[0]?.label ?? path.nodes[0]?.id ?? "";
	path.relations.forEach((relation, index) => {
		const previous = path.nodes[index];
		const next = path.nodes[index + 1];
		text += relation.sourceId === previous?.id
			? ` -[${relation.relation}]-> ${next?.label ?? next?.id}`
			: ` <-[${relation.relation}]- ${next?.label ?? next?.id}`;
	});
	return text;
}

function safeLimit(value: unknown, fallback = 10): number {
	return Math.max(1, Math.min(Number(value) || fallback, MAX_LIMIT));
}

export interface NodeView {
	id: string;
	name: string;
	label: string;
	type: string;
	description: string;
	scope: Scope;
}

export interface RelationView {
	id: string;
	relation: string;
	sourceId: string;
	targetId: string;
	information: string;
	description: string;
	scope: Scope;
}

export interface NodeSummary {
	id: string;
	label: string;
	type: string;
}

interface RelationEntry {
	relationId: string;
	source?: NodeSummary;
	target?: NodeSummary;
	information: string;
	description: string;
}

// The one node shape every read tool returns.
export function nodeView(node: GraphNode): NodeView {
	return {
		id: node.id,
		name: node.name,
		label: node.label,
		type: node.type,
		description: node.description ?? "",
		scope: node.scope ?? [],
	};
}

// The one relation shape every read tool returns.
export function relationView(relation: GraphRelation): RelationView {
	return {
		id: relation.id,
		relation: relation.relation,
		sourceId: relation.sourceId,
		targetId: relation.targetId,
		information: relation.information ?? "",
		description: relation.description ?? "",
		scope: relation.scope ?? [],
	};
}

function nodeSummary(node: GraphNode | undefined, fallbackId: string): NodeSummary {
	return node
		? { id: node.id, label: node.label, type: node.type }
		: { id: fallbackId, label: fallbackId, type: "" };
}

export class GraphReadService {
	graphStore: GraphStore;
	graphSearch: GraphSearch;
	schemaConfig: SchemaSource;
	capabilities: Capabilities;

	constructor({ graphStore, vectorStore, graphSearch, schemaConfig }: { graphStore: GraphStore; vectorStore: SearchStore; graphSearch: GraphSearch; schemaConfig: SchemaSource }) {
		this.graphStore = graphStore;
		this.graphSearch = graphSearch;
		this.schemaConfig = schemaConfig;
		this.capabilities = storeCapabilities(graphStore, vectorStore);
	}

	// Accepts a node id ("node:booking_screen") or a bare name ("booking_screen", "Booking Screen").
	nodeId(reference: unknown): string {
		const text = String(reference ?? "").trim();
		if (!text) {
			throw httpError("A node id or name is required.", 400);
		}

		return nodeIdFromReference(text);
	}

	// A scope filter value ("" for none); unknown values are a 400 error.
	scopeFilter(scope: ScopeInput): string {
		return normalizeScopeFilter(scope, loadGraphSchema(this.schemaConfig));
	}

	async nodesById(ids: string[]): Promise<Map<string, GraphNode>> {
		const nodes = await this.graphStore.getNodesByIds(ids);
		return new Map(nodes.map((node) => [node.id, node]));
	}

	// match "hybrid" searches by words and by meaning (GraphSearch); "text" finds the query as typed, parts of words
	// included.
	// `scope` keeps nodes that state the filtered value, or no value, in each filtered dimension.
	async searchNodes({ query, match = "hybrid", type = "", scope = "", limit }: { query: string; match?: string; type?: string; scope?: ScopeInput; limit?: number }) {
		const count = safeLimit(limit);
		const nodeType = toSnakeCase(type);
		const scopeFilter = this.scopeFilter(scope);
		if (match === "text") {
			const nodes = await this.graphStore.searchNodes(query, count, { type: nodeType, scope: scopeFilter });
			return { match, results: nodes.map(nodeView) };
		}

		const hits = await this.graphSearch.searchNodes(query, count, { type: nodeType, scope: scopeFilter });
		const byId = await this.nodesById(hits.map((hit) => hit.id));
		return {
			match: "hybrid",
			// distance: lower is closer, null when only the words matched. Hits whose node is no longer in the graph
			// (stale vectors) are skipped.
			results: hits.flatMap((hit) => {
				const node = byId.get(hit.id);
				return node ? [{ ...nodeView(node), matchedBy: hit.matchedBy, distance: hit.distance }] : [];
			}),
		};
	}

	async searchRelations({ query, relationType = "", scope = "", limit }: { query: string; relationType?: string; scope?: ScopeInput; limit?: number }) {
		const hits = await this.graphSearch.searchRelations(query, safeLimit(limit), { relation: toSnakeCase(relationType), scope: this.scopeFilter(scope) });
		const relations = await this.graphStore.getRelationsByIds(hits.map((hit) => hit.id));
		const relationById = new Map(relations.map((relation) => [relation.id, relation]));
		const endpoints = await this.nodesById(relations.flatMap((relation) => [relation.sourceId, relation.targetId]));

		return {
			results: hits.flatMap((hit) => {
				const relation = relationById.get(hit.id);
				if (!relation) {
					return [];
				}
				return [{
					...relationView(relation),
					source: nodeSummary(endpoints.get(relation.sourceId), relation.sourceId),
					target: nodeSummary(endpoints.get(relation.targetId), relation.targetId),
					matchedBy: hit.matchedBy,
					distance: hit.distance,
				}];
			}),
		};
	}

	// One node with its relations grouped by direction, then by relation type.
	async getNode({ node }: { node: string }) {
		const stored = await this.requireNode(node);
		const id = stored.id;

		const relations = await this.graphStore.getRelationsForNode(id);
		const neighbours = await this.nodesById(relations.map((relation) => (relation.sourceId === id ? relation.targetId : relation.sourceId)));
		const outgoing: Record<string, RelationEntry[]> = {};
		const incoming: Record<string, RelationEntry[]> = {};
		for (const relation of relations) {
			const isOutgoing = relation.sourceId === id;
			const group = isOutgoing ? outgoing : incoming;
			const otherId = isOutgoing ? relation.targetId : relation.sourceId;
			(group[relation.relation] ??= []).push({
				relationId: relation.id,
				[isOutgoing ? "target" : "source"]: nodeSummary(neighbours.get(otherId), otherId),
				information: relation.information ?? "",
				description: relation.description ?? "",
			});
		}

		return {
			node: nodeView(stored),
			relationCount: relations.length,
			outgoing,
			incoming,
		};
	}

	async requireNode(reference: unknown): Promise<GraphNode> {
		const id = this.nodeId(reference);
		const stored = await this.graphStore.getNode(id);
		if (!stored) {
			throw httpError(`Node not found: ${id}. Use search_nodes to find the exact name.`, 404);
		}

		return stored;
	}

	// The ids of several nodes, each once. Names every unknown one, so the agent can correct them together.
	async requireNodeIds(references: string[]): Promise<string[]> {
		const ids = [...new Set(references.map((reference) => this.nodeId(reference)))];
		if (ids.length === 0) {
			throw httpError("A node id or name is required.", 400);
		}
		const existing = new Set(await this.graphStore.getExistingNodeIds(ids));
		const missing = ids.filter((id) => !existing.has(id));
		if (missing.length > 0) {
			throw httpError(`Node not found: ${missing.join(", ")}. Use search_nodes to find the exact name.`, 404);
		}

		return ids;
	}

	// Walks out from one or several nodes, `depth` hops (1..4), into one result without duplicates. Nodes carry their
	// hop `distance` from the nearest start node; `truncated` is true when `limit` cut the result.
	async exploreGraph({ from, depth = 1, direction = "both", relationTypes = [], nodeTypes = [], scope = "", limit = 100 }: {
		from: string | string[];
		depth?: number;
		direction?: NonNullable<ExpandOptions["direction"]>;
		relationTypes?: string[];
		nodeTypes?: string[];
		scope?: ScopeInput;
		limit?: number;
	}) {
		const startIds = await this.requireNodeIds([from].flat());
		const hops = Math.max(1, Math.min(Number(depth) || 1, 4));
		const result = await this.graphStore.expandFromNodes(startIds, hops, {
			direction,
			relationTypes: relationTypes.map((type) => toSnakeCase(type)).filter(Boolean),
			nodeTypes: nodeTypes.map((type) => toSnakeCase(type)).filter(Boolean),
			limit: Math.max(1, Math.min(Number(limit) || 100, 500)),
			scope: this.scopeFilter(scope),
		});

		return {
			from: startIds,
			depth: hops,
			direction,
			truncated: Boolean(result.truncated),
			nodes: result.nodes
				.map((node) => ({ ...nodeView(node), distance: node.distance }))
				.sort((left, right) => left.distance - right.distance || String(left.label).localeCompare(String(right.label))),
			relations: result.relations.map(relationView),
		};
	}

	// Shortest paths between two nodes (either direction), each with a readable one-line summary.
	async findPaths({ from, to, maxDepth = 4, relationTypes = [], limit = 5 }: { from: string; to: string; maxDepth?: number; relationTypes?: string[]; limit?: number }) {
		requireCapability(this.capabilities, "paths");
		const source = await this.requireNode(from);
		const target = await this.requireNode(to);
		if (source.id === target.id) {
			throw httpError("from and to are the same node; use get_node instead.", 400);
		}
		// The capability check guarantees the method.
		const paths = await this.graphStore.findPaths!(source.id, target.id, {
			maxDepth: Math.max(1, Math.min(Number(maxDepth) || 4, 6)),
			relationTypes: relationTypes.map((type) => toSnakeCase(type)).filter(Boolean),
			limit: Math.max(1, Math.min(Number(limit) || 5, 20)),
		});

		return {
			from: source.id,
			to: target.id,
			paths: paths.map((path) => ({
				length: path.relations.length,
				summary: pathSummary(path),
				nodes: path.nodes.map(nodeView),
				relations: path.relations.map(relationView),
			})),
		};
	}

	// A read-only Cypher query; the store's runReadOnlyQuery() enforces read-only, the timeout, and the row cap.
	async queryCypher({ cypher, params = {}, limit = 100 }: { cypher: string; params?: unknown; limit?: number }): Promise<QueryRows> {
		requireCapability(this.capabilities, "cypher");
		if (params === null || typeof params !== "object" || Array.isArray(params)) {
			throw httpError("params must be an object of query parameters.", 400);
		}

		// The capability check guarantees the method.
		return this.graphStore.runReadOnlyQuery!(cypher, params as Record<string, unknown>, {
			limit: Math.max(1, Math.min(Number(limit) || 100, 500)),
			timeoutMs: QUERY_TIMEOUT_MS,
		});
	}

	// Approved types with descriptions and how many nodes/relations use each, plus field guidance.
	async getSchemaOverview() {
		const schema = loadGraphSchema(this.schemaConfig);
		const counts = await this.graphStore.countByType();
		const nodeCounts = new Map(counts.nodeTypes.map((row) => [row.type, row.count]));
		const relationCounts = new Map(counts.relationTypes.map((row) => [row.type, row.count]));
		const approvedNodeTypes = new Set(schema.nodeTypes.map((entry) => entry.name));
		const approvedRelationTypes = new Set(schema.relationshipTypes.map((entry) => entry.name));

		return {
			nodeTypes: schema.nodeTypes.map((entry) => ({ name: entry.name, description: entry.description, ...(entry.namePrefix ? { namePrefix: entry.namePrefix } : {}), nodeCount: nodeCounts.get(entry.name) ?? 0 })),
			relationTypes: schema.relationshipTypes.map((entry) => ({ name: entry.name, description: entry.description, relationCount: relationCounts.get(entry.name) ?? 0 })),
			// Types still used in the graph but no longer in the schema (for example removed in the editor).
			unapprovedTypesInGraph: {
				nodeTypes: counts.nodeTypes.filter((row) => !approvedNodeTypes.has(row.type)),
				relationTypes: counts.relationTypes.filter((row) => !approvedRelationTypes.has(row.type)),
			},
			totals: {
				nodes: counts.nodeTypes.reduce((sum, row) => sum + row.count, 0),
				relations: counts.relationTypes.reduce((sum, row) => sum + row.count, 0),
			},
			// Scope dimensions with their allowed values (null: none declared, any dimension and value accepted).
			scopeDimensions: scopeDimensions(schema, "node"),
			fieldGuidance: formatFieldGuidance(schema),
		};
	}
}

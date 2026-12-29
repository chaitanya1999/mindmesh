import * as z from "zod/v4";

import { hitlShortRef, searchedBy } from "../toolSupport.ts";
import type { ToolContext } from "../toolSupport.ts";

// Read tools over the approved graph. Tools for optional store features are registered only when the
// configured stores support them (capabilities).

const QUERY_CYPHER_DESCRIPTION = [
	"Runs one read-only Cypher query on the approved graph, for questions the other tools would need many calls for (for example every screen with its sections and their fields). ",
	"Graph model: (:KnowledgeNode {id, name, label, type, description, scope, createdAt, updatedAt})-[:RELATES_TO {id, relation, sourceId, targetId, information, description, scope}]->(:KnowledgeNode). ",
	"`scope` is a list of \"dimension:value\" strings (for example [\"region:emea\", \"team:billing\"]), or absent when unscoped; a dimension with no entry is not stated. Nodes for region emea: WHERE 'region:emea' IN coalesce(n.scope, []) OR none(s IN coalesce(n.scope, []) WHERE s STARTS WITH 'region:'). ",
	"Every node has the label KnowledgeNode and every relationship the type RELATES_TO; the meaning is in the `type` and `relation` properties. Node ids are \"node:<name>\". ",
	"Example: MATCH (s:KnowledgeNode {type: 'screen'})-[:RELATES_TO {relation: 'contains'}]->(x:KnowledgeNode) RETURN s.label, collect(x.label). ",
	"Neo4j checks that the query only reads; writes, schema changes, LOAD CSV, dbms.* and apoc.* are refused. 10 second timeout, at most `limit` rows. Pending proposals are not in Neo4j.",
].join("");

export function registerGraphTools({ services, search, capabilities, scopes, readTool }: ToolContext): void {
	const { graphReadService, hitlService, ragService } = services;
	const { scopeFilter, relationScopeFilter } = scopes;

	readTool(
		"search_context",
		"Search Context",
		[
			`Builds MindMesh's ready-made context for a question: the nodes that fit it best, ${searchedBy(search)}, expanded through the graph. `,
			"Use it as the first step for a question; use search_nodes, get_node, and the other read tools when it misses something. ",
			"Cite node and relation ids in square brackets for graph-backed claims. With includePending, pending proposals are added as unverified knowledge: keep them separate from approved facts and say who contributed them.",
		].join(""),
		{
			query: z.string().describe("The question or topic to build context for. It has to stand on its own: MindMesh does not see the conversation, so write names instead of \"it\" or \"that screen\"."),
			includePending: z.boolean().optional().describe("Also include pending (unapproved) proposals as unverified knowledge. Default false."),
			depth: z.number().int().min(0).max(4).optional().describe("How many relation hops to expand from the closest nodes. Default: the server setting."),
			...scopeFilter,
		},
		async ({ query, includePending = false, depth, scope }) => {
			const result = await ragService.retrieveContext({ query, includeUnverifiedKnowledge: includePending, depth, scope });
			return {
				query,
				depth: result.depth,
				scope: result.scope,
				context: result.context,
				entryNodes: result.entryNodes.map((entry) => ({
					id: entry.id,
					label: entry.metadata?.label ?? "",
					type: entry.metadata?.type ?? "",
					matchedBy: entry.matchedBy,
					distance: entry.distance,
				})),
				...(includePending ? {
					pending: {
						verified: false,
						context: result.unverifiedContext,
						proposals: result.unverifiedNotes.map((note) => ({ ref: hitlShortRef(note.id), id: note.id, author: note.userName, verified: false })),
					},
				} : {}),
			};
		},
	);

	readTool(
		"search_nodes",
		"Search Nodes",
		[
			"Finds approved graph nodes. match \"hybrid\" (default) searches ",
			[search.bm25 && "by words (names, API and field names, error codes, other names in descriptions)", search.vector && "by meaning"].filter(Boolean).join(" and "),
			search.bm25 && search.vector ? ", and merges both" : "",
			"; match \"text\" finds the query exactly as typed, also inside words. ",
			"Use it to check whether an entity already exists before proposing it. Results are full node records with ids; `matchedBy` says which search found each one.",
		].join(""),
		{
			query: z.string().describe("Name, phrase, or description to search for."),
			match: z.enum(["hybrid", "text"]).optional().describe("hybrid (default) or text."),
			type: z.string().optional().describe("Only nodes of this node type (see get_schema)."),
			...scopeFilter,
			limit: z.number().int().min(1).max(50).optional().describe("Maximum results. Default 10."),
		},
		async ({ query, match, type, scope, limit }) => graphReadService.searchNodes({ query, match, type, scope, limit }),
	);

	readTool(
		"search_relations",
		"Search Relations",
		`Finds approved relations (facts between two nodes) ${searchedBy(search)}: endpoint names, relation type, information and description. Optionally of one relation type. Each result has the relation, its information and description, and both endpoint nodes.`,
		{
			query: z.string().describe("The fact or relationship to search for."),
			relationType: z.string().optional().describe("Only relations of this type (see get_schema)."),
			...relationScopeFilter,
			limit: z.number().int().min(1).max(50).optional().describe("Maximum results. Default 10."),
		},
		async ({ query, relationType, scope, limit }) => graphReadService.searchRelations({ query, relationType, scope, limit }),
	);

	readTool(
		"get_node",
		"Get Node",
		"One approved node by id (node:booking_screen) or exact name (booking_screen), with its relations grouped by direction (outgoing, incoming) and relation type. With includePending (default), also lists pending proposals that would change the node or its relations, marked unverified. If the node is not found, use search_nodes.",
		{
			node: z.string().describe("Node id (node:...) or exact node name."),
			includePending: z.boolean().optional().describe("Include pending proposals touching this node. Default true."),
		},
		async ({ node, includePending = true }) => {
			const result = await graphReadService.getNode({ node });
			if (!includePending) {
				return result;
			}
			const pendingChanges = await hitlService.proposalsTouchingNode(result.node.id);
			return { ...result, pendingChanges: pendingChanges.map((item) => ({ ref: hitlShortRef(item.id), ...item })) };
		},
	);

	readTool(
		"explore_graph",
		"Explore Graph",
		"Walks the approved graph out from one node or several, up to `depth` hops (1-4), for impact and dependency questions. Several start nodes give one combined result without duplicates, so pass them together instead of calling once per node. Direction \"out\" follows relations the node starts (what it uses), \"in\" follows relations pointing at it (what uses it), \"both\" (default) follows all. Optional relation-type and node-type filters. Each node carries its hop `distance` from the nearest start node; `truncated` is true when `limit` cut the result.",
		{
			from: z.union([z.string(), z.array(z.string()).min(1).max(50)]).describe("Start node id (node:...) or exact name, or a list of them (up to 50)."),
			depth: z.number().int().min(1).max(4).optional().describe("Hops to walk. Default 1."),
			direction: z.enum(["both", "out", "in"]).optional().describe("both (default), out, or in."),
			relationTypes: z.array(z.string()).optional().describe("Only follow relations of these types."),
			nodeTypes: z.array(z.string()).optional().describe("Only reach nodes of these types."),
			...scopeFilter,
			limit: z.number().int().min(1).max(500).optional().describe("Maximum nodes in the whole result. Start nodes count, but are always returned. Default 100."),
		},
		async ({ from, depth, direction, relationTypes, nodeTypes, scope, limit }) => graphReadService.exploreGraph({ from, depth, direction, relationTypes, nodeTypes, scope, limit }),
	);

	if (capabilities.paths) {
		readTool(
			"find_paths",
			"Find Paths",
			"Shortest paths between two approved nodes, following relations in either direction, up to `maxDepth` relations (1-6): how X is connected to Y. Each path has a one-line summary with relation directions, plus its nodes and relations.",
			{
				from: z.string().describe("Start node id (node:...) or exact name."),
				to: z.string().describe("End node id (node:...) or exact name."),
				maxDepth: z.number().int().min(1).max(6).optional().describe("Longest path to look for. Default 4."),
				relationTypes: z.array(z.string()).optional().describe("Only paths made of these relation types."),
				limit: z.number().int().min(1).max(20).optional().describe("Maximum paths. Default 5."),
			},
			async ({ from, to, maxDepth, relationTypes, limit }) => graphReadService.findPaths({ from, to, maxDepth, relationTypes, limit }),
		);
	}

	if (capabilities.cypher) {
		readTool(
			"query_cypher",
			"Query Cypher",
			QUERY_CYPHER_DESCRIPTION,
			{
				cypher: z.string().describe("A read-only Cypher query. Use $name placeholders for values."),
				params: z.record(z.string(), z.any()).optional().describe("Values for the $name placeholders."),
				limit: z.number().int().min(1).max(500).optional().describe("Maximum rows. Default 100."),
			},
			async ({ cypher, params, limit }) => graphReadService.queryCypher({ cypher, params, limit }),
		);
	}

	readTool(
		"get_schema",
		"Get Schema",
		"The approved node and relation types with descriptions and how many nodes or relations use each, totals, types still used in the graph but no longer approved, and field guidance (what each record field should contain). Use it to learn what the graph holds and which types to use.",
		{},
		async () => graphReadService.getSchemaOverview(),
	);
}

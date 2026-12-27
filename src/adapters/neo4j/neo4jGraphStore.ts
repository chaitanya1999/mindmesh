import neo4j from "neo4j-driver";
import type { Driver, ManagedTransaction, Node, QueryResult, Relationship, Session, SessionConfig } from "neo4j-driver";
import type { Neo4jConfig } from "../../core/contracts/config.ts";
import type { GraphNode, GraphPayload, GraphRelation, GraphSlice, StoredGraph } from "../../core/contracts/records.ts";
import { parseScope, scopeFilterEntries } from "../../core/contracts/scope.ts";
import type { ScopeInput } from "../../core/contracts/scope.ts";
import type {
	DatabaseInfo,
	ExpandedGraph,
	ExpandOptions,
	GraphStore,
	GraphStoreCapabilities,
	PathOptions,
	QueryRows,
	ReadOnlyQueryOptions,
	TextSearchOptions,
	TypeCount,
} from "../../core/contracts/stores.ts";
import { httpError } from "../../shared/httpError.ts";
import {
	formatNode,
	formatRelationship,
	formatRelationshipWithEndpoints,
	mergedScope,
	nodeSearchProperties,
	plainRows,
	relationSearchProperties,
	scopeCondition,
	scopeParameters,
	toPlainValue,
} from "./neo4jRecords.ts";

// Upper bound on nodes returned by one expansion.
const EXPANSION_NODE_LIMIT = 2000;
// Words in one full-text query. Lucene refuses a query of more than 1,024 clauses, and each word is one clause per
// indexed property (two); a longer text is several queries whose scores are added up.
const TEXT_QUERY_WORDS = 400;
// Records given their search properties per transaction when an older graph gets the full-text indexes.
const SEARCH_BACKFILL_BATCH = 1000;

function compactString(value: unknown): string {
	return String(value ?? "").trim();
}

function sessionOptions(config: Neo4jConfig): SessionConfig {
	// Omitting the database uses the server's default database (the only user
	// database on Community Edition).
	if (!config.database || config.database === "neo4j") {
		return {};
	}

	return { database: config.database };
}

// Lucene queries for the words, each quoted so that nothing in it is read as query syntax.
function textQueries(words: string[], nameWeight: number): string[] {
	const clauses = words.map((word) => {
		const term = `"${word.replace(/[\\"]/g, "\\$&")}"`;
		return `searchNames:${term}^${nameWeight} searchText:${term}`;
	});
	const queries: string[] = [];
	for (let start = 0; start < clauses.length; start += TEXT_QUERY_WORDS) {
		queries.push(clauses.slice(start, start + TEXT_QUERY_WORDS).join(" "));
	}
	return queries;
}

// Sets what the full-text indexes read, from the records as stored (an update can keep a stored description), in the
// transaction that stored them, so the index never differs from the graph.
async function writeSearchProperties(tx: ManagedTransaction, { nodes = [], relations = [] }: Partial<GraphSlice>): Promise<void> {
	if (nodes.length > 0) {
		await tx.run(
			"UNWIND $rows AS row MATCH (n:KnowledgeNode {id: row.id}) SET n.searchNames = row.searchNames, n.searchText = row.searchText",
			{ rows: nodes.map((node) => ({ id: node.id, ...nodeSearchProperties(node) })) },
		);
	}
	if (relations.length > 0) {
		await tx.run(
			"UNWIND $rows AS row MATCH ()-[r:RELATES_TO {id: row.id}]->() SET r.searchNames = row.searchNames, r.searchText = row.searchText",
			{ rows: relations.map((relation) => ({ id: relation.id, ...relationSearchProperties(relation) })) },
		);
	}
}

export class Neo4jGraphStore implements GraphStore {
	// Optional features this store supports (src/core/contracts/stores.ts).
	capabilities: GraphStoreCapabilities = Object.freeze({ cypher: true, paths: true });
	config: Neo4jConfig;
	driver: Driver;
	sessionOptions: SessionConfig;
	constraintsReady: Promise<void> | null = null;

	constructor(config: Neo4jConfig) {
		this.config = config;
		this.driver = neo4j.driver(config.uri, neo4j.auth.basic(config.username, config.password));
		this.sessionOptions = sessionOptions(config);
	}

	async verifyConnectivity(): Promise<void> {
		await this.driver.verifyConnectivity();
	}

	// Uniqueness of the custom `id` is enforced by Neo4j constraints. They and the indexes are created once per
	// process, before the first write or full-text search. Requires Neo4j 5.23+ (calendar versions such as 2025.x count as newer).
	ensureConstraints(): Promise<void> {
		this.constraintsReady ??= this.createConstraints().catch((error) => {
			this.constraintsReady = null;
			throw error;
		});
		return this.constraintsReady;
	}

	async createConstraints(): Promise<void> {
		const session = this.driver.session(this.sessionOptions);

		try {
			const versionResult = await session.run("CALL dbms.components() YIELD versions RETURN versions[0] AS version");
			const version = String(versionResult.records[0]?.get("version") ?? "");
			const [major = 0, minor = 0] = version.split(".").map((part) => Number.parseInt(part, 10) || 0);
			// 5.23 is the oldest version with the CALL (variables) { ... } subquery syntax used by expandFromNodes().
			if (major < 5 || (major === 5 && minor < 23)) {
				throw new Error(`MindMesh needs Neo4j 5.23 or later; the server reports version ${version || "unknown"}.`);
			}

			try {
				await session.run("CREATE CONSTRAINT knowledge_node_id IF NOT EXISTS FOR (n:KnowledgeNode) REQUIRE n.id IS UNIQUE");
			} catch (error) {
				throw new Error(`Could not enforce unique KnowledgeNode ids (duplicate ids may exist): ${(error as Error).message}`);
			}

			await session.run("CREATE CONSTRAINT relates_to_id IF NOT EXISTS FOR ()-[r:RELATES_TO]-() REQUIRE r.id IS UNIQUE");
			// Type filters in search, traversal, and agent queries.
			await session.run("CREATE INDEX knowledge_node_type IF NOT EXISTS FOR (n:KnowledgeNode) ON (n.type)");
			await session.run("CREATE INDEX relates_to_relation IF NOT EXISTS FOR ()-[r:RELATES_TO]-() ON (r.relation)");
			// Full-text search (BM25). They change with the transaction that changes the record.
			await session.run("CREATE FULLTEXT INDEX knowledge_node_text IF NOT EXISTS FOR (n:KnowledgeNode) ON EACH [n.searchNames, n.searchText]");
			await session.run("CREATE FULLTEXT INDEX relates_to_text IF NOT EXISTS FOR ()-[r:RELATES_TO]-() ON EACH [r.searchNames, r.searchText]");
			await this.backfillSearchProperties(session);
			await session.run("CALL db.awaitIndex(\"knowledge_node_text\", 60)");
			await session.run("CALL db.awaitIndex(\"relates_to_text\", 60)");
		} finally {
			await session.close();
		}
	}

	// Records from before the full-text search, or written by other tools, have no search properties yet.
	async backfillSearchProperties(session: Session): Promise<void> {
		let written: number;
		do {
			written = await session.executeWrite(async (tx) => {
				const limit = neo4j.int(SEARCH_BACKFILL_BATCH);
				const nodeResult = await tx.run("MATCH (n:KnowledgeNode) WHERE n.id IS NOT NULL AND n.searchNames IS NULL RETURN n LIMIT $limit", { limit });
				const relationResult = await tx.run("MATCH ()-[r:RELATES_TO]->() WHERE r.id IS NOT NULL AND r.searchNames IS NULL RETURN r LIMIT $limit", { limit });
				const nodes = nodeResult.records.map((record) => formatNode(record.get("n")));
				const relations = relationResult.records.map((record) => formatRelationship(record.get("r")));
				await writeSearchProperties(tx, { nodes, relations });
				return nodes.length + relations.length;
			});
		} while (written > 0);
	}

	// ---------- Reads ----------

	async getGraphPreview(limit = 150): Promise<GraphSlice> {
		const session = this.driver.session(this.sessionOptions);
		const safeLimit = Math.max(1, Math.min(Number(limit) || 150, 500));

		try {
			const result = await session.executeRead((tx) =>
				tx.run(
					`
					MATCH (n:KnowledgeNode)
					WITH n
					ORDER BY coalesce(n.updatedAt, n.createdAt, "") DESC, n.label ASC
					LIMIT $limit
					WITH collect(n) AS nodes
					OPTIONAL MATCH (source:KnowledgeNode)-[relationship:RELATES_TO]->(target:KnowledgeNode)
					WHERE source IN nodes AND target IN nodes
					RETURN nodes, collect(DISTINCT relationship) AS relationships
					`,
					{ limit: neo4j.int(safeLimit) },
				),
			);

			if (result.records.length === 0) {
				return { nodes: [], relations: [] };
			}

			const record = result.records[0];
			const nodes = (record.get("nodes") ?? []).filter(Boolean).map(formatNode);
			const relations = (record.get("relationships") ?? []).filter(Boolean).map(formatRelationship);

			return { nodes, relations };
		} finally {
			await session.close();
		}
	}

	async getGraphSnapshot(limit = 5000): Promise<GraphSlice> {
		const session = this.driver.session(this.sessionOptions);
		const safeLimit = Math.max(1, Math.min(Number(limit) || 5000, 10000));

		try {
			const result = await session.executeRead((tx) =>
				tx.run(
					`
					MATCH (n:KnowledgeNode)
					WITH n
					ORDER BY coalesce(n.updatedAt, n.createdAt, "") DESC, n.label ASC
					LIMIT $limit
					WITH collect(n) AS nodes
					OPTIONAL MATCH (source:KnowledgeNode)-[relationship:RELATES_TO]->(target:KnowledgeNode)
					WHERE source IN nodes AND target IN nodes
					RETURN nodes, collect(DISTINCT relationship) AS relationships
					`,
					{ limit: neo4j.int(safeLimit) },
				),
			);

			if (result.records.length === 0) {
				return { nodes: [], relations: [] };
			}

			const record = result.records[0];
			const nodes = (record.get("nodes") ?? []).filter(Boolean).map(formatNode);
			const relations = (record.get("relationships") ?? []).filter(Boolean).map(formatRelationship);

			return { nodes, relations };
		} finally {
			await session.close();
		}
	}

	async getRandomNode(): Promise<GraphNode | null> {
		const session = this.driver.session(this.sessionOptions);

		try {
			const result = await session.executeRead((tx) =>
				tx.run(
					`
					MATCH (n:KnowledgeNode)
					RETURN n
					ORDER BY rand()
					LIMIT 1
					`,
				),
			);

			return result.records[0] ? formatNode(result.records[0].get("n")) : null;
		} finally {
			await session.close();
		}
	}

	async getNode(nodeId: string): Promise<GraphNode | null> {
		const session = this.driver.session(this.sessionOptions);

		try {
			const result = await session.executeRead((tx) =>
				tx.run("MATCH (n:KnowledgeNode {id: $nodeId}) RETURN n", { nodeId }),
			);

			return result.records[0] ? formatNode(result.records[0].get("n")) : null;
		} finally {
			await session.close();
		}
	}

	async getExistingNodeIds(nodeIds: string[]): Promise<string[]> {
		const ids = [...new Set((nodeIds ?? []).filter(Boolean))];
		if (ids.length === 0) {
			return [];
		}

		const session = this.driver.session(this.sessionOptions);

		try {
			const result = await session.executeRead((tx) =>
				tx.run("MATCH (n:KnowledgeNode) WHERE n.id IN $ids RETURN n.id AS id", { ids }),
			);

			return result.records.map((record) => record.get("id"));
		} finally {
			await session.close();
		}
	}

	async getNodesByIds(nodeIds: string[]): Promise<GraphNode[]> {
		const ids = [...new Set((nodeIds ?? []).filter(Boolean))];
		if (ids.length === 0) {
			return [];
		}

		const session = this.driver.session(this.sessionOptions);

		try {
			const result = await session.executeRead((tx) =>
				tx.run("MATCH (n:KnowledgeNode) WHERE n.id IN $ids RETURN n", { ids }),
			);

			return result.records.map((record) => formatNode(record.get("n")));
		} finally {
			await session.close();
		}
	}

	async getRelationsByIds(relationIds: string[]): Promise<GraphRelation[]> {
		const ids = [...new Set((relationIds ?? []).filter(Boolean))];
		if (ids.length === 0) {
			return [];
		}

		const session = this.driver.session(this.sessionOptions);

		try {
			const result = await session.executeRead((tx) =>
				tx.run(
					`
					MATCH (source:KnowledgeNode)-[relationship:RELATES_TO]->(target:KnowledgeNode)
					WHERE relationship.id IN $ids
					RETURN relationship, source.id AS sourceId, target.id AS targetId
					`,
					{ ids },
				),
			);

			return result.records.map((record) => formatRelationshipWithEndpoints(record.get("relationship"), record.get("sourceId"), record.get("targetId")));
		} finally {
			await session.close();
		}
	}

	async getRelation(relationId: string): Promise<GraphRelation | null> {
		const session = this.driver.session(this.sessionOptions);

		try {
			const result = await session.executeRead((tx) =>
				tx.run(
					`
					MATCH (source:KnowledgeNode)-[relationship:RELATES_TO {id: $relationId}]->(target:KnowledgeNode)
					RETURN relationship, source.id AS sourceId, target.id AS targetId
					`,
					{ relationId },
				),
			);

			if (result.records.length === 0) {
				return null;
			}

			const record = result.records[0]!;
			return formatRelationshipWithEndpoints(record.get("relationship"), record.get("sourceId"), record.get("targetId"));
		} finally {
			await session.close();
		}
	}

	async getNodeNeighborhood(nodeId: string, depth = 1): Promise<ExpandedGraph> {
		return this.expandFromNodes([nodeId], depth);
	}

	async getRelationsForNode(nodeId: string): Promise<GraphRelation[]> {
		const session = this.driver.session(this.sessionOptions);

		try {
			const result = await session.executeRead((tx) =>
				tx.run(
					`
					MATCH (source:KnowledgeNode)-[relationship:RELATES_TO]->(target:KnowledgeNode)
					WHERE source.id = $nodeId OR target.id = $nodeId
					RETURN relationship, source.id AS sourceId, target.id AS targetId
					ORDER BY relationship.relation ASC
					`,
					{ nodeId },
				),
			);

			return result.records.map((record) => formatRelationshipWithEndpoints(
				record.get("relationship"),
				record.get("sourceId"),
				record.get("targetId"),
			));
		} finally {
			await session.close();
		}
	}

	// Breadth-first expansion: one query per hop, so the cost follows the size of the neighbourhood instead of
	// the number of paths (a variable-length path query explodes on dense graphs). Returns the start nodes,
	// every node within `depth` hops (each with its hop `distance`), and every relation traversed.
	// Options (explore_graph): direction "both" | "out" | "in", relationTypes, nodeTypes, limit (max nodes),
	// scope (a scope filter: neighbours and relations that fail it are not followed).
	async expandFromNodes(nodeIds: string[], depth: number, { direction = "both", relationTypes = [], nodeTypes = [], limit = EXPANSION_NODE_LIMIT, scope = "" }: ExpandOptions = {}): Promise<ExpandedGraph> {
		const safeDepth = Math.max(0, Math.min(Number(depth) || 0, 8));
		const ids = [...new Set((nodeIds ?? []).filter(Boolean))];
		const pattern = direction === "out"
			? "(n)-[r:RELATES_TO]->(m:KnowledgeNode)"
			: direction === "in"
				? "(n)<-[r:RELATES_TO]-(m:KnowledgeNode)"
				: "(n)-[r:RELATES_TO]-(m:KnowledgeNode)";
		const session = this.driver.session(this.sessionOptions);
		const nodes = new Map<string, GraphNode & { distance: number }>();
		const relations = new Map<string, GraphRelation>();
		let truncated = false;

		try {
			const startResult = await session.executeRead((tx) =>
				tx.run("MATCH (n:KnowledgeNode) WHERE n.id IN $ids RETURN n", { ids }),
			);
			for (const record of startResult.records) {
				const node = formatNode(record.get("n"));
				nodes.set(node.id, { ...node, distance: 0 });
			}

			let frontier = [...nodes.keys()];
			for (let hop = 1; hop <= safeDepth && frontier.length > 0; hop += 1) {
				const hopResult = await session.executeRead((tx) =>
					tx.run(
						`
						MATCH (n:KnowledgeNode)
						WHERE n.id IN $frontier
						MATCH ${pattern}
						WHERE (size($relationTypes) = 0 OR r.relation IN $relationTypes)
							AND (size($nodeTypes) = 0 OR m.type IN $nodeTypes)
							AND ${scopeCondition("m")}
							AND ${scopeCondition("r", "relationScopeFilter")}
						RETURN r, startNode(r).id AS sourceId, endNode(r).id AS targetId, m
						`,
						{ frontier, relationTypes, nodeTypes, nodeScopeFilter: scopeFilterEntries(scope, "node"), relationScopeFilter: scopeFilterEntries(scope, "relation") },
					),
				);
				const next: string[] = [];
				for (const record of hopResult.records) {
					const neighbour = formatNode(record.get("m"));
					if (!nodes.has(neighbour.id)) {
						if (nodes.size >= limit) {
							truncated = true;
							continue;
						}
						nodes.set(neighbour.id, { ...neighbour, distance: hop });
						next.push(neighbour.id);
					}
					const relation = formatRelationshipWithEndpoints(record.get("r"), record.get("sourceId"), record.get("targetId"));
					relations.set(relation.id, relation);
				}
				frontier = next;
			}

			return { nodes: [...nodes.values()], relations: [...relations.values()], truncated };
		} finally {
			await session.close();
		}
	}

	// ---------- Search and queries ----------

	// Case-insensitive substring match on id, label, name, type, and description; exact label/name matches first.
	async searchNodes(query: string, limit = 20, { type = "", scope = "" }: { type?: string; scope?: ScopeInput } = {}): Promise<GraphNode[]> {
		const session = this.driver.session(this.sessionOptions);
		const text = compactString(query).toLowerCase();
		const safeLimit = Math.max(1, Math.min(Number(limit) || 20, 100));

		if (!text) {
			return [];
		}

		try {
			const result = await session.executeRead((tx) =>
				tx.run(
					`
					MATCH (n:KnowledgeNode)
					WHERE ($type = "" OR n.type = $type)
						AND ${scopeCondition("n")}
						AND (toLower(coalesce(n.id, "")) CONTAINS $query
						OR toLower(coalesce(n.label, "")) CONTAINS $query
						OR toLower(coalesce(n.name, "")) CONTAINS $query
						OR toLower(coalesce(n.type, "")) CONTAINS $query
						OR toLower(coalesce(n.description, "")) CONTAINS $query)
					RETURN n
					ORDER BY
						CASE
							WHEN toLower(coalesce(n.label, "")) = $query THEN 0
							WHEN toLower(coalesce(n.name, "")) = $query THEN 1
							WHEN toLower(coalesce(n.label, "")) STARTS WITH $query THEN 2
							WHEN toLower(coalesce(n.name, "")) STARTS WITH $query THEN 3
							ELSE 4
						END,
						n.label ASC
					LIMIT $limit
					`,
					{ query: text, type: compactString(type), nodeScopeFilter: scopeFilterEntries(scope, "node"), limit: neo4j.int(safeLimit) },
				),
			);

			return result.records.map((record) => formatNode(record.get("n")));
		} finally {
			await session.close();
		}
	}

	// Full-text search (BM25 is Neo4j's scoring): nodes that contain any of the words, best first. A score is a sum
	// over the words, so adding up the scores of several queries equals one query with all words.
	async textSearchNodes(words: string[], limit: number, { type = "", scope = "", nameWeight = 1 }: TextSearchOptions & { type?: string } = {}): Promise<GraphNode[]> {
		if (words.length === 0) {
			return [];
		}
		await this.ensureConstraints();
		const session = this.driver.session(this.sessionOptions);

		try {
			const result = await session.executeRead((tx) =>
				tx.run(
					`
					UNWIND $queries AS query
					CALL db.index.fulltext.queryNodes("knowledge_node_text", query) YIELD node, score
					WITH node AS n, sum(score) AS score
					WHERE ($type = "" OR n.type = $type) AND ${scopeCondition("n")}
					RETURN n
					ORDER BY score DESC, n.id
					LIMIT $limit
					`,
					{ queries: textQueries(words, nameWeight), type: compactString(type), nodeScopeFilter: scopeFilterEntries(scope, "node"), limit: neo4j.int(limit) },
				),
			);
			return result.records.map((record) => formatNode(record.get("n")));
		} finally {
			await session.close();
		}
	}

	async textSearchRelations(words: string[], limit: number, { relation = "", scope = "", nameWeight = 1 }: TextSearchOptions & { relation?: string } = {}): Promise<GraphRelation[]> {
		if (words.length === 0) {
			return [];
		}
		await this.ensureConstraints();
		const session = this.driver.session(this.sessionOptions);

		try {
			const result = await session.executeRead((tx) =>
				tx.run(
					`
					UNWIND $queries AS query
					CALL db.index.fulltext.queryRelationships("relates_to_text", query) YIELD relationship, score
					WITH relationship AS r, sum(score) AS score
					WHERE ($relation = "" OR r.relation = $relation) AND ${scopeCondition("r", "relationScopeFilter")}
					RETURN r
					ORDER BY score DESC, r.id
					LIMIT $limit
					`,
					{ queries: textQueries(words, nameWeight), relation: compactString(relation), relationScopeFilter: scopeFilterEntries(scope, "relation"), limit: neo4j.int(limit) },
				),
			);
			return result.records.map((record) => formatRelationship(record.get("r")));
		} finally {
			await session.close();
		}
	}

	// Shortest paths between two nodes, in either direction, up to maxDepth (1..6) relations.
	async findPaths(fromId: string, toId: string, { maxDepth = 4, relationTypes = [], limit = 5 }: PathOptions = {}): Promise<GraphSlice[]> {
		const depth = Math.max(1, Math.min(Number(maxDepth) || 4, 6));
		const session = this.driver.session(this.sessionOptions);

		try {
			const result = await session.executeRead((tx) =>
				tx.run(
					`
					MATCH (a:KnowledgeNode {id: $fromId}), (b:KnowledgeNode {id: $toId})
					MATCH p = allShortestPaths((a)-[:RELATES_TO*..${depth}]-(b))
					WHERE size($relationTypes) = 0 OR all(r IN relationships(p) WHERE r.relation IN $relationTypes)
					RETURN nodes(p) AS pathNodes,
						[r IN relationships(p) | {relationship: r, sourceId: startNode(r).id, targetId: endNode(r).id}] AS pathRelations
					LIMIT $limit
					`,
					{ fromId, toId, relationTypes, limit: neo4j.int(Math.max(1, Math.min(Number(limit) || 5, 20))) },
				),
			);

			return result.records.map((record) => ({
				nodes: (record.get("pathNodes") as Node[]).map(formatNode),
				relations: (record.get("pathRelations") as { relationship: Relationship; sourceId: string; targetId: string }[])
					.map((item) => formatRelationshipWithEndpoints(item.relationship, item.sourceId, item.targetId)),
			}));
		} finally {
			await session.close();
		}
	}

	// Runs an agent's Cypher only if Neo4j itself reports it as read-only (EXPLAIN query type "r"), in a read
	// transaction with a timeout, returning at most `limit` rows as plain JSON values.
	async runReadOnlyQuery(cypher: string, params: Record<string, unknown> = {}, { limit = 100, timeoutMs = 10000 }: ReadOnlyQueryOptions = {}): Promise<QueryRows> {
		const text = String(cypher ?? "").trim();
		if (!text) {
			throw httpError("A Cypher query is required.", 400);
		}
		if (/\bLOAD\s+CSV\b/i.test(text) || /\b(dbms|apoc)\s*\./i.test(text)) {
			throw httpError("LOAD CSV, dbms.* and apoc.* are not allowed in query_cypher.", 400);
		}
		// SHOW SETTINGS, SHOW TRANSACTIONS and similar reveal server configuration or other sessions, not graph knowledge.
		if (/^\s*SHOW\b/i.test(text) && !/^\s*SHOW\s+(?:\w+\s+)?(?:INDEX|INDEXES|CONSTRAINT|CONSTRAINTS)\b/i.test(text)) {
			throw httpError("Only SHOW INDEXES and SHOW CONSTRAINTS are allowed in query_cypher.", 400);
		}

		const session = this.driver.session({ ...this.sessionOptions, defaultAccessMode: neo4j.session.READ });
		try {
			let plan: QueryResult;
			try {
				plan = await session.run(`EXPLAIN ${text}`, params);
			} catch (error) {
				throw httpError(`Invalid Cypher: ${(error as Error).message}`, 400);
			}
			const queryType = plan.summary.queryType;
			if (queryType !== "r") {
				throw httpError(`query_cypher runs read-only queries only; Neo4j reports this query as "${queryType}" (r = read, rw/w = write, s = schema).`, 400);
			}

			return await session.executeRead(async (tx) => {
				const result = tx.run(text, params);
				const rows: Record<string, unknown>[] = [];
				let truncated = false;
				for await (const record of result) {
					if (rows.length >= limit) {
						truncated = true;
						break;
					}
					rows.push(Object.fromEntries(record.keys.map((key) => [key, toPlainValue(record.get(key))])));
				}
				return { columns: rows[0] ? Object.keys(rows[0]) : [], rows, truncated };
			}, { timeout: timeoutMs });
		} finally {
			await session.close();
		}
	}

	// How many nodes use each node type and how many relations use each relation type.
	async countByType(): Promise<{ nodeTypes: TypeCount[]; relationTypes: TypeCount[] }> {
		const session = this.driver.session(this.sessionOptions);

		try {
			const nodeResult = await session.executeRead((tx) =>
				tx.run("MATCH (n:KnowledgeNode) RETURN n.type AS type, count(n) AS count ORDER BY count DESC, type ASC"),
			);
			const relationResult = await session.executeRead((tx) =>
				tx.run("MATCH ()-[r:RELATES_TO]->() RETURN r.relation AS type, count(r) AS count ORDER BY count DESC, type ASC"),
			);
			const rows = (result: QueryResult): TypeCount[] => result.records.map((record) => ({
				type: record.get("type") ?? "",
				count: neo4j.integer.toNumber(record.get("count")),
			}));

			return { nodeTypes: rows(nodeResult), relationTypes: rows(relationResult) };
		} finally {
			await session.close();
		}
	}

	// ---------- Writes ----------

	// Applies a whole payload in ONE transaction: relation deletes, node deletes, node upserts, relation
	// upserts. Either everything is committed or nothing is. Deletes of items that are already gone are
	// no-ops, so applying the same payload again is safe. Returns what Neo4j actually stored, so vector
	// documents match the graph exactly (same as a reindex).
	async applyGraph(graphPayload: GraphPayload): Promise<StoredGraph> {
		await this.ensureConstraints();
		const session = this.driver.session(this.sessionOptions);
		const now = new Date().toISOString();
		const storedNodes: GraphNode[] = [];
		const storedRelations: GraphRelation[] = [];
		const deletedNodeIds = new Set<string>();
		const deletedRelationIds = new Set<string>();

		try {
			await session.executeWrite(async (tx) => {
				// executeWrite may retry the function on transient errors, so start from empty results.
				storedNodes.length = 0;
				storedRelations.length = 0;
				deletedNodeIds.clear();
				deletedRelationIds.clear();

				for (const relationDelete of graphPayload.relationDeletes ?? []) {
					await tx.run("MATCH ()-[r:RELATES_TO {id: $id}]->() DELETE r", { id: relationDelete.id });
					deletedRelationIds.add(relationDelete.id);
				}

				for (const nodeDelete of graphPayload.nodeDeletes ?? []) {
					const deleteResult = await tx.run(
						`
						MATCH (n:KnowledgeNode {id: $id})
						OPTIONAL MATCH (n)-[r:RELATES_TO]-()
						WITH n, collect(r.id) AS relationIds
						DETACH DELETE n
						RETURN relationIds
						`,
						{ id: nodeDelete.id },
					);
					deletedNodeIds.add(nodeDelete.id);
					for (const relationId of deleteResult.records[0]?.get("relationIds") ?? []) {
						if (relationId) {
							deletedRelationIds.add(relationId);
						}
					}
				}

				for (const node of graphPayload.nodes ?? []) {
					const nodeResult = await tx.run(
						`
						MERGE (n:KnowledgeNode {id: $id})
						ON CREATE SET n.createdAt = $now
						SET n.label = $label,
								n.name = $name,
								n.type = $type,
								n.description = CASE WHEN $description = "" THEN coalesce(n.description, "") ELSE $description END,
								n.scope = ${mergedScope("n")},
								n.updatedAt = $now
						RETURN n
						`,
						{
							...node,
							description: compactString(node.description),
							...scopeParameters(node.scope),
							now,
						},
					);
					storedNodes.push(...nodeResult.records.map((record) => formatNode(record.get("n"))));
				}

				for (const relation of graphPayload.relations ?? []) {
					const relationResult = await tx.run(
						`
						MATCH (source:KnowledgeNode {id: $sourceId})
						MATCH (target:KnowledgeNode {id: $targetId})
						MERGE (source)-[r:RELATES_TO {id: $id}]->(target)
						ON CREATE SET r.createdAt = $now
						SET r.sourceId = $sourceId,
								r.targetId = $targetId,
								r.relation = $relation,
								r.information = CASE WHEN $information = "" THEN coalesce(r.information, "") ELSE $information END,
								r.description = CASE WHEN $description = "" THEN coalesce(r.description, "") ELSE $description END,
								r.scope = ${mergedScope("r")},
								r.updatedAt = $now
						RETURN r, source.id AS sourceId, target.id AS targetId
						`,
						{
							...relation,
							information: compactString(relation.information),
							description: compactString(relation.description),
							...scopeParameters(relation.scope),
							now,
						},
					);
					// Endpoints are checked before apply; a missing one here means the graph changed meanwhile.
					if (relationResult.records.length === 0) {
						throw httpError(`Relation ${relation.sourceId} -> ${relation.targetId} was not stored: an endpoint node does not exist.`, 409);
					}
					storedRelations.push(...relationResult.records.map((record) => (
						formatRelationshipWithEndpoints(record.get("r"), record.get("sourceId"), record.get("targetId"))
					)));
				}
				await writeSearchProperties(tx, { nodes: storedNodes, relations: storedRelations });
			});

			return {
				nodes: storedNodes,
				relations: storedRelations,
				deletedNodeIds: [...deletedNodeIds],
				deletedRelationIds: [...deletedRelationIds],
			};
		} finally {
			await session.close();
		}
	}

	async upsertNode(node: GraphNode): Promise<GraphNode> {
		await this.ensureConstraints();
		const session = this.driver.session(this.sessionOptions);
		const now = new Date().toISOString();

		try {
			return await session.executeWrite(async (tx) => {
				const result = await tx.run(
					`
					MERGE (n:KnowledgeNode {id: $id})
					ON CREATE SET n.createdAt = $now
					SET n.label = $label,
							n.name = $name,
							n.type = $type,
							n.description = $description,
							n.scope = CASE WHEN size($scope) = 0 THEN null ELSE $scope END,
							n.updatedAt = $now
					RETURN n
					`,
					{
						id: node.id,
						label: compactString(node.label),
						name: compactString(node.name),
						type: compactString(node.type),
						description: compactString(node.description),
						scope: parseScope(node.scope),
						now,
					},
				);
				const stored = formatNode(result.records[0]!.get("n"));
				await writeSearchProperties(tx, { nodes: [stored] });
				return stored;
			});
		} finally {
			await session.close();
		}
	}

	async deleteNode(nodeId: string): Promise<{ nodeId: string; relationIds: string[] }> {
		const session = this.driver.session(this.sessionOptions);

		try {
			const result = await session.executeWrite((tx) =>
				tx.run(
					`
					MATCH (n:KnowledgeNode {id: $nodeId})
					OPTIONAL MATCH (n)-[relationship:RELATES_TO]-()
					WITH n, collect(relationship.id) AS relationIds
					DETACH DELETE n
					RETURN relationIds
					`,
					{ nodeId },
				),
			);

			return {
				nodeId,
				relationIds: [...new Set(((result.records[0]?.get("relationIds") ?? []) as string[]).filter(Boolean))],
			};
		} finally {
			await session.close();
		}
	}

	// Writes the relation exactly as given. With `replaceId` (a direct edit that changed the relation's id),
	// the old relation is deleted in the same transaction, so a failed write never loses it. The earliest
	// createdAt of the replaced relations is kept.
	async upsertRelation(relation: GraphRelation, { replaceId = "" }: { replaceId?: string } = {}): Promise<GraphRelation> {
		await this.ensureConstraints();
		const session = this.driver.session(this.sessionOptions);
		const now = new Date().toISOString();
		const replaceIds = [...new Set([relation.id, replaceId].filter(Boolean))];

		try {
			return await session.executeWrite(async (tx) => {
				const result = await tx.run(
					`
					MATCH (source:KnowledgeNode {id: $sourceId})
					MATCH (target:KnowledgeNode {id: $targetId})
					OPTIONAL MATCH ()-[old:RELATES_TO]->()
					WHERE old.id IN $replaceIds
					WITH source, target, collect(old) AS olds
					WITH source, target, olds, coalesce(reduce(earliest = null, o IN olds |
						CASE WHEN earliest IS NULL OR o.createdAt < earliest THEN o.createdAt ELSE earliest END), $now) AS createdAt
					FOREACH (o IN olds | DELETE o)
					CREATE (source)-[relationship:RELATES_TO {
						id: $id,
						sourceId: $sourceId,
						targetId: $targetId,
						relation: $relation,
						information: $information,
						description: $description,
						scope: CASE WHEN size($scope) = 0 THEN null ELSE $scope END,
						createdAt: createdAt,
						updatedAt: $now
					}]->(target)
					RETURN relationship, source.id AS sourceId, target.id AS targetId
					`,
					{
						id: relation.id,
						sourceId: relation.sourceId,
						targetId: relation.targetId,
						relation: compactString(relation.relation),
						information: compactString(relation.information),
						description: compactString(relation.description),
						scope: parseScope(relation.scope),
						replaceIds,
						now,
					},
				);
				const record = result.records[0];
				if (!record) {
					throw httpError("Source or target node was not found.", 404);
				}
				const stored = formatRelationshipWithEndpoints(record.get("relationship"), record.get("sourceId"), record.get("targetId"));
				await writeSearchProperties(tx, { relations: [stored] });
				return stored;
			});
		} finally {
			await session.close();
		}
	}

	async deleteRelation(relationId: string): Promise<{ relationId: string }> {
		const session = this.driver.session(this.sessionOptions);

		try {
			const result = await session.executeWrite((tx) =>
				tx.run(
					`
					MATCH ()-[relationship:RELATES_TO {id: $relationId}]->()
					DELETE relationship
					RETURN $relationId AS relationId
					`,
					{ relationId },
				),
			);

			if (result.records.length === 0) {
				throw httpError("Relation was not found.", 404);
			}

			return { relationId };
		} finally {
			await session.close();
		}
	}

	// ---------- Admin ----------

	// Admin wipe: deletes every KnowledgeNode and its relations (MindMesh's data only; other labels in the
	// same database are left alone), in batches so a large graph does not need one huge transaction.
	async deleteAllKnowledge(): Promise<{ deletedNodes: number; deletedRelations: number }> {
		await this.ensureConstraints();
		const session = this.driver.session(this.sessionOptions);

		try {
			const before = await session.run(`
				MATCH (n:KnowledgeNode)
				OPTIONAL MATCH (n)-[r:RELATES_TO]->()
				RETURN count(DISTINCT n) AS nodes, count(r) AS relations
			`);
			await session.run("MATCH (n:KnowledgeNode) CALL (n) { DETACH DELETE n } IN TRANSACTIONS OF 1000 ROWS");
			const record = before.records[0];
			return {
				deletedNodes: record ? neo4j.integer.toNumber(record.get("nodes")) : 0,
				deletedRelations: record ? neo4j.integer.toNumber(record.get("relations")) : 0,
			};
		} finally {
			await session.close();
		}
	}

	// Admin restore into an emptied graph: writes nodes and relations exactly as backed up, timestamps included,
	// in one transaction, so a failed restore leaves the graph empty instead of half written.
	async restoreGraph({ nodes = [], relations = [] }: { nodes?: GraphNode[]; relations?: GraphRelation[] }): Promise<GraphSlice> {
		await this.ensureConstraints();
		const session = this.driver.session(this.sessionOptions);
		const nodeRows = nodes.map((node) => ({
			id: node.id,
			label: compactString(node.label),
			name: compactString(node.name),
			type: compactString(node.type),
			description: compactString(node.description),
			scope: parseScope(node.scope),
			createdAt: node.createdAt ?? null,
			updatedAt: node.updatedAt ?? null,
		}));
		const relationRows = relations.map((relation) => ({
			id: relation.id,
			sourceId: relation.sourceId,
			targetId: relation.targetId,
			relation: compactString(relation.relation),
			information: compactString(relation.information),
			description: compactString(relation.description),
			scope: parseScope(relation.scope),
			createdAt: relation.createdAt ?? null,
			updatedAt: relation.updatedAt ?? null,
		}));

		try {
			const stored = await session.executeWrite(async (tx) => {
				const nodeResult = await tx.run(
					`
					UNWIND $rows AS row
					CREATE (n:KnowledgeNode {
						id: row.id, label: row.label, name: row.name, type: row.type, description: row.description,
						scope: CASE WHEN size(row.scope) = 0 THEN null ELSE row.scope END,
						createdAt: coalesce(row.createdAt, $now), updatedAt: coalesce(row.updatedAt, row.createdAt, $now)
					})
					RETURN n
					`,
					{ rows: nodeRows, now: new Date().toISOString() },
				);
				const relationResult = await tx.run(
					`
					UNWIND $rows AS row
					MATCH (source:KnowledgeNode {id: row.sourceId})
					MATCH (target:KnowledgeNode {id: row.targetId})
					CREATE (source)-[r:RELATES_TO {
						id: row.id, sourceId: row.sourceId, targetId: row.targetId, relation: row.relation,
						information: row.information, description: row.description,
						scope: CASE WHEN size(row.scope) = 0 THEN null ELSE row.scope END,
						createdAt: coalesce(row.createdAt, $now), updatedAt: coalesce(row.updatedAt, row.createdAt, $now)
					}]->(target)
					RETURN r
					`,
					{ rows: relationRows, now: new Date().toISOString() },
				);
				if (relationResult.records.length !== relationRows.length) {
					throw httpError(`Only ${relationResult.records.length} of ${relationRows.length} relations found their endpoints; nothing was restored.`, 409);
				}
				const restored = {
					nodes: nodeResult.records.map((record) => formatNode(record.get("n"))),
					relations: relationResult.records.map((record) => formatRelationship(record.get("r"))),
				};
				await writeSearchProperties(tx, restored);
				return restored;
			});
			return stored;
		} finally {
			await session.close();
		}
	}

	// Every node and relation id, for the admin consistency check against the vector index.
	async listIds(): Promise<{ nodeIds: string[]; relationIds: string[] }> {
		const session = this.driver.session(this.sessionOptions);

		try {
			const nodes = await session.executeRead((tx) => tx.run("MATCH (n:KnowledgeNode) RETURN n.id AS id"));
			const relations = await session.executeRead((tx) => tx.run("MATCH ()-[r:RELATES_TO]->() RETURN r.id AS id"));
			return {
				nodeIds: nodes.records.map((record) => record.get("id")),
				relationIds: relations.records.map((record) => record.get("id")),
			};
		} finally {
			await session.close();
		}
	}

	// Version, edition, database, data outside MindMesh, constraints, and indexes, for the admin overview.
	async getDatabaseInfo(): Promise<DatabaseInfo> {
		const session = this.driver.session(this.sessionOptions);

		try {
			const component = (await session.run("CALL dbms.components() YIELD name, versions, edition RETURN name, versions[0] AS version, edition")).records[0];
			const other = (await session.run("MATCH (n) WHERE NOT n:KnowledgeNode RETURN count(n) AS count")).records[0];
			const constraints = await session.run("SHOW CONSTRAINTS YIELD name, type, entityType, labelsOrTypes, properties RETURN name, type, entityType, labelsOrTypes, properties");
			const indexes = await session.run("SHOW INDEXES YIELD name, type, state, entityType, labelsOrTypes, properties RETURN name, type, state, entityType, labelsOrTypes, properties");
			const rows = plainRows;

			return {
				name: component?.get("name") ?? "",
				version: component?.get("version") ?? "",
				edition: component?.get("edition") ?? "",
				database: this.config.database || "(default)",
				nodesOutsideMindMesh: other ? neo4j.integer.toNumber(other.get("count")) : 0,
				constraints: rows(constraints),
				indexes: rows(indexes),
			};
		} finally {
			await session.close();
		}
	}

	async smokeTest(): Promise<void> {
		const session = this.driver.session(this.sessionOptions);
		const id = `node:kg_poc_smoke_${Date.now()}`;

		try {
			await session.executeWrite((tx) =>
				tx.run(
					`
					CREATE (n:KnowledgeNode {
						id: $id,
						label: "KG POC Smoke",
						name: "kg_poc_smoke",
						type: "smoke_test",
						description: "Temporary connection test node",
						createdAt: $now,
						updatedAt: $now
					})
					RETURN n
					`,
					{ id, now: new Date().toISOString() },
				),
			);

			const readResult = await session.executeRead((tx) =>
				tx.run("MATCH (n:KnowledgeNode {id: $id}) RETURN n", { id }),
			);

			if (readResult.records.length !== 1) {
				throw new Error("Neo4j smoke node was not readable after write.");
			}
		} finally {
			await session.executeWrite((tx) =>
				tx.run("MATCH (n:KnowledgeNode {id: $id}) DETACH DELETE n", { id }),
			);
			await session.close();
		}
	}

	// ---------- Shutdown ----------

	async close(): Promise<void> {
		await this.driver.close();
	}
}

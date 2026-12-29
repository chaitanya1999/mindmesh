import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { GraphNode, GraphPayload, GraphRelation, GraphSlice, StoredGraph } from "../../core/contracts/records.ts";
import { matchesScope, mergeScope, parseScope, scopeFilterEntries } from "../../core/contracts/scope.ts";
import type { Scope, ScopeInput, ScopeKind } from "../../core/contracts/scope.ts";
import { nodeSearchTexts, relationSearchTexts } from "../../core/contracts/searchTexts.ts";
import type {
	DatabaseInfo,
	ExpandedGraph,
	ExpandOptions,
	GraphStore,
	GraphStoreCapabilities,
	PathOptions,
	TextSearchOptions,
	TypeCount,
} from "../../core/contracts/stores.ts";
import { httpError } from "../../shared/httpError.ts";
import { inTransaction, openDatabase } from "./database.ts";
import { GRAPH_MIGRATIONS } from "./migrations.ts";
import { anyWord, WordIndex } from "./wordIndex.ts";
import type { IndexedRecord } from "./wordIndex.ts";

// Upper bound on nodes returned by one expansion.
const EXPANSION_NODE_LIMIT = 2000;

type Row = Record<string, SQLInputValue>;

// One relation followed from a node that was already reached.
interface Step {
	relation: GraphRelation;
	fromId: string;
	toId: string;
}

function compactString(value: unknown): string {
	return String(value ?? "").trim();
}

function clamp(value: unknown, fallback: number, max: number): number {
	return Math.max(1, Math.min(Number(value) || fallback, max));
}

function unique(ids: string[] | undefined): string[] {
	return [...new Set((ids ?? []).filter(Boolean))];
}

function toNode(row: Row): GraphNode {
	return {
		id: String(row.id),
		label: String(row.label),
		name: String(row.name),
		type: String(row.type),
		description: String(row.description),
		scope: JSON.parse(String(row.scope)) as Scope,
		createdAt: String(row.created_at),
		updatedAt: String(row.updated_at),
	};
}

function toRelation(row: Row): GraphRelation {
	return {
		id: String(row.id),
		sourceId: String(row.source_id),
		targetId: String(row.target_id),
		relation: String(row.relation),
		information: String(row.information),
		description: String(row.description),
		scope: JSON.parse(String(row.scope)) as Scope,
		createdAt: String(row.created_at),
		updatedAt: String(row.updated_at),
	};
}

function nodeWords(node: GraphNode): IndexedRecord {
	const { names, text } = nodeSearchTexts(node);
	return { id: node.id, texts: [names, text] };
}

function relationWords(relation: GraphRelation): IndexedRecord {
	const { names, text } = relationSearchTexts(relation);
	return { id: relation.id, texts: [names, text] };
}

// The graph in one SQLite file, for a machine without a database server: nodes and relations are two tables, the search
// by words is FTS5, and walks and paths follow the relations level by level. Same rules as Neo4jGraphStore
// (test/helpers/graphStoreContract.ts runs on both); no Cypher. `textSearch: false` (search.bm25 in config.json) leaves
// out the search by words, so it also runs on a Node build without FTS5.
export class SqliteGraphStore implements GraphStore {
	// Optional features this store supports (src/core/contracts/stores.ts).
	capabilities: GraphStoreCapabilities = { cypher: false, paths: true };
	db: DatabaseSync;
	filePath: string;
	hasWordIndex: boolean;
	nodeIndex: WordIndex;
	relationIndex: WordIndex;

	constructor(filePath: string, { textSearch = true }: { textSearch?: boolean } = {}) {
		if (!filePath) {
			throw new Error("Missing graph.sqlite.path in config.json (for example data/graph/graph.db).");
		}
		this.filePath = filePath;
		this.db = openDatabase(filePath, { name: "graph database", migrations: GRAPH_MIGRATIONS });
		// SQLite's own lower() changes only a to z.
		this.db.function("lower_text", { deterministic: true }, (text) => String(text).toLowerCase());
		this.db.function("in_scope", { deterministic: true }, (stored, filter, kind) => (
			matchesScope(JSON.parse(String(stored)), JSON.parse(String(filter)), kind as ScopeKind) ? 1 : 0
		));
		this.hasWordIndex = textSearch;
		this.nodeIndex = new WordIndex(this.db, { table: "node_words", idColumn: "node_id", columns: ["names", "words"] });
		this.relationIndex = new WordIndex(this.db, { table: "relation_words", idColumn: "relation_id", columns: ["names", "words"] });
		if (textSearch) {
			inTransaction(this.db, () => {
				this.nodeIndex.refresh(this.selectNodes("").map(nodeWords));
				this.relationIndex.refresh(this.selectRelations("").map(relationWords));
			});
		}
	}

	async verifyConnectivity(): Promise<void> {
		this.db.prepare("SELECT 1").get();
	}

	// The time written to a record; tests replace it.
	now(): string {
		return new Date().toISOString();
	}

	// ---------- Rows ----------

	selectNodes(clause: string, params: Row = {}): GraphNode[] {
		return (this.db.prepare(`SELECT nodes.* FROM nodes ${clause}`).all(params) as Row[]).map(toNode);
	}

	selectRelations(clause: string, params: Row = {}): GraphRelation[] {
		return (this.db.prepare(`SELECT relations.* FROM relations ${clause}`).all(params) as Row[]).map(toRelation);
	}

	putNode(node: GraphNode): void {
		this.db.prepare(
			`INSERT INTO nodes (id, name, label, type, description, scope, created_at, updated_at)
			VALUES (:id, :name, :label, :type, :description, :scope, :createdAt, :updatedAt)
			ON CONFLICT (id) DO UPDATE SET name = excluded.name, label = excluded.label, type = excluded.type,
				description = excluded.description, scope = excluded.scope, created_at = excluded.created_at, updated_at = excluded.updated_at`,
		).run({
			id: node.id,
			name: node.name,
			label: node.label,
			type: node.type,
			description: node.description,
			scope: JSON.stringify(node.scope),
			createdAt: node.createdAt!,
			updatedAt: node.updatedAt!,
		});
	}

	putRelation(relation: GraphRelation): void {
		this.db.prepare(
			`INSERT INTO relations (id, source_id, target_id, relation, information, description, scope, created_at, updated_at)
			VALUES (:id, :sourceId, :targetId, :relation, :information, :description, :scope, :createdAt, :updatedAt)
			ON CONFLICT (id) DO UPDATE SET source_id = excluded.source_id, target_id = excluded.target_id, relation = excluded.relation,
				information = excluded.information, description = excluded.description, scope = excluded.scope,
				created_at = excluded.created_at, updated_at = excluded.updated_at`,
		).run({
			id: relation.id,
			sourceId: relation.sourceId,
			targetId: relation.targetId,
			relation: relation.relation,
			information: relation.information,
			description: relation.description,
			scope: JSON.stringify(relation.scope),
			createdAt: relation.createdAt!,
			updatedAt: relation.updatedAt!,
		});
	}

	// Deletes a node and, through the foreign keys, its relations; returns the ids of those relations.
	removeNode(nodeId: string): string[] {
		const relationIds = this.selectRelations("WHERE source_id = :nodeId OR target_id = :nodeId", { nodeId }).map(({ id }) => id);
		this.db.prepare("DELETE FROM nodes WHERE id = ?").run(nodeId);
		if (this.hasWordIndex) {
			this.nodeIndex.remove([nodeId]);
			this.relationIndex.remove(relationIds);
		}
		return relationIds;
	}

	removeRelations(ids: string[]): number {
		const { changes } = this.db.prepare("DELETE FROM relations WHERE id IN (SELECT value FROM json_each(?))").run(JSON.stringify(ids));
		if (this.hasWordIndex) {
			this.relationIndex.remove(ids);
		}
		return Number(changes);
	}

	// Indexes records as stored, in the transaction that stored them.
	indexWords({ nodes = [], relations = [] }: Partial<GraphSlice>): void {
		if (this.hasWordIndex) {
			// A payload can hold a record twice; the last one is what is stored.
			this.nodeIndex.replace([...new Map(nodes.map((node) => [node.id, node])).values()].map(nodeWords));
			this.relationIndex.replace([...new Map(relations.map((relation) => [relation.id, relation])).values()].map(relationWords));
		}
	}

	// ---------- Reads ----------

	async getNode(nodeId: string): Promise<GraphNode | null> {
		return this.selectNodes("WHERE id = :id", { id: compactString(nodeId) })[0] ?? null;
	}

	async getNodesByIds(nodeIds: string[]): Promise<GraphNode[]> {
		return this.selectNodes("WHERE id IN (SELECT value FROM json_each(:ids))", { ids: JSON.stringify(unique(nodeIds)) });
	}

	async getExistingNodeIds(nodeIds: string[]): Promise<string[]> {
		return (await this.getNodesByIds(nodeIds)).map(({ id }) => id);
	}

	async getRelation(relationId: string): Promise<GraphRelation | null> {
		return this.selectRelations("WHERE id = :id", { id: compactString(relationId) })[0] ?? null;
	}

	async getRelationsByIds(relationIds: string[]): Promise<GraphRelation[]> {
		return this.selectRelations("WHERE id IN (SELECT value FROM json_each(:ids))", { ids: JSON.stringify(unique(relationIds)) });
	}

	async getRelationsForNode(nodeId: string): Promise<GraphRelation[]> {
		return this.selectRelations("WHERE source_id = :nodeId OR target_id = :nodeId ORDER BY relation, id", { nodeId: compactString(nodeId) });
	}

	// The most recently changed nodes, and the relations between them.
	recentGraph(limit: number): GraphSlice {
		const recent = "nodes ORDER BY updated_at DESC, label, id LIMIT :limit";
		return {
			nodes: this.selectNodes("ORDER BY updated_at DESC, label, id LIMIT :limit", { limit }),
			relations: this.selectRelations(
				`WHERE source_id IN (SELECT id FROM ${recent}) AND target_id IN (SELECT id FROM ${recent}) ORDER BY id`,
				{ limit },
			),
		};
	}

	async getGraphPreview(limit = 150): Promise<GraphSlice> {
		return this.recentGraph(clamp(limit, 150, 500));
	}

	async getGraphSnapshot(limit = 5000): Promise<GraphSlice> {
		return this.recentGraph(clamp(limit, 5000, 10000));
	}

	async getRandomNode(): Promise<GraphNode | null> {
		return this.selectNodes("ORDER BY random() LIMIT 1")[0] ?? null;
	}

	async countByType(): Promise<{ nodeTypes: TypeCount[]; relationTypes: TypeCount[] }> {
		const count = (table: string, column: string): TypeCount[] => (
			this.db.prepare(`SELECT ${column} AS type, count(*) AS count FROM ${table} GROUP BY ${column} ORDER BY count DESC, type`).all() as Row[]
		).map((row) => ({ type: String(row.type), count: Number(row.count) }));
		return { nodeTypes: count("nodes", "type"), relationTypes: count("relations", "relation") };
	}

	// ---------- Walks ----------

	// Every relation that leaves one of the nodes in the given direction. Ordered, so a walk cut short by its limit
	// returns the same nodes every time.
	stepsFrom(nodeIds: string[], direction: "both" | "out" | "in"): Step[] {
		const ids = JSON.stringify(nodeIds);
		const outgoing = direction === "in" ? [] : this.selectRelations("WHERE source_id IN (SELECT value FROM json_each(:ids)) ORDER BY id", { ids });
		const incoming = direction === "out" ? [] : this.selectRelations("WHERE target_id IN (SELECT value FROM json_each(:ids)) ORDER BY id", { ids });
		return [
			...outgoing.map((relation) => ({ relation, fromId: relation.sourceId, toId: relation.targetId })),
			...incoming.map((relation) => ({ relation, fromId: relation.targetId, toId: relation.sourceId })),
		];
	}

	// Breadth-first, one level per hop: the start nodes, every node within `depth` hops (each with its hop `distance`),
	// and every relation followed. Neighbours and relations that fail a filter are not followed; the start nodes are
	// always returned.
	async expandFromNodes(nodeIds: string[], depth: number, { direction = "both", relationTypes = [], nodeTypes = [], limit = EXPANSION_NODE_LIMIT, scope = "" }: ExpandOptions = {}): Promise<ExpandedGraph> {
		const safeDepth = Math.max(0, Math.min(Number(depth) || 0, 8));
		const filtered = { node: scopeFilterEntries(scope, "node").length > 0, relation: scopeFilterEntries(scope, "relation").length > 0 };
		const known = new Map((await this.getNodesByIds(nodeIds)).map((node) => [node.id, node]));
		const nodes = new Map(unique(nodeIds).flatMap((id): [string, GraphNode & { distance: number }][] => {
			const node = known.get(id);
			return node ? [[id, { ...node, distance: 0 }]] : [];
		}));
		const relations = new Map<string, GraphRelation>();
		let truncated = false;

		let frontier = [...nodes.keys()];
		for (let hop = 1; hop <= safeDepth && frontier.length > 0; hop += 1) {
			const steps = this.stepsFrom(frontier, direction).filter(({ relation }) => (
				(relationTypes.length === 0 || relationTypes.includes(relation.relation))
				&& (!filtered.relation || matchesScope(relation.scope, scope, "relation"))
			));
			for (const node of await this.getNodesByIds(steps.map(({ toId }) => toId).filter((id) => !known.has(id)))) {
				known.set(node.id, node);
			}
			const next: string[] = [];
			for (const { relation, toId } of steps) {
				const neighbour = known.get(toId);
				if (!neighbour || (nodeTypes.length > 0 && !nodeTypes.includes(neighbour.type)) || (filtered.node && !matchesScope(neighbour.scope, scope, "node"))) {
					continue;
				}
				if (!nodes.has(toId)) {
					if (nodes.size >= limit) {
						truncated = true;
						continue;
					}
					nodes.set(toId, { ...neighbour, distance: hop });
					next.push(toId);
				}
				relations.set(relation.id, relation);
			}
			frontier = next;
		}

		return { nodes: [...nodes.values()], relations: [...relations.values()], truncated };
	}

	async getNodeNeighborhood(nodeId: string, depth = 1): Promise<ExpandedGraph> {
		return this.expandFromNodes([nodeId], depth);
	}

	// Shortest paths between two different nodes, in either direction, up to maxDepth (1..6) relations. Level by level
	// from the start, each node keeps every relation that reaches it in the fewest steps; the paths are read back from
	// the end.
	async findPaths(fromId: string, toId: string, { maxDepth = 4, relationTypes = [], limit = 5 }: PathOptions = {}): Promise<GraphSlice[]> {
		const depth = clamp(maxDepth, 4, 6);
		const reachedBy = new Map<string, Step[]>([[fromId, []]]);
		let frontier = [fromId];
		for (let length = 1; length <= depth && frontier.length > 0 && !reachedBy.has(toId); length += 1) {
			const next = new Map<string, Step[]>();
			for (const step of this.stepsFrom(frontier, "both")) {
				if (!reachedBy.has(step.toId) && (relationTypes.length === 0 || relationTypes.includes(step.relation.relation))) {
					next.set(step.toId, [...(next.get(step.toId) ?? []), step]);
				}
			}
			next.forEach((steps, nodeId) => reachedBy.set(nodeId, steps));
			frontier = [...next.keys()];
		}

		function* pathsTo(nodeId: string): Generator<Step[]> {
			if (nodeId === fromId) {
				yield [];
				return;
			}
			for (const step of reachedBy.get(nodeId) ?? []) {
				for (const path of pathsTo(step.fromId)) {
					yield [...path, step];
				}
			}
		}

		const found: Step[][] = [];
		if (fromId !== toId) {
			for (const path of pathsTo(toId)) {
				found.push(path);
				if (found.length >= clamp(limit, 5, 20)) {
					break;
				}
			}
		}
		const nodes = new Map((await this.getNodesByIds([fromId, ...found.flat().map((step) => step.toId)])).map((node) => [node.id, node]));
		return found.map((path) => ({
			nodes: [fromId, ...path.map((step) => step.toId)].map((id) => nodes.get(id)!),
			relations: path.map((step) => step.relation),
		}));
	}

	// ---------- Search ----------

	// Case-insensitive substring match on id, label, name, type, and description; exact label/name matches first.
	async searchNodes(query: string, limit = 20, { type = "", scope = "" }: { type?: string; scope?: ScopeInput } = {}): Promise<GraphNode[]> {
		const text = compactString(query).toLowerCase();
		if (!text) {
			return [];
		}
		return this.selectNodes(
			`WHERE (:type = '' OR type = :type)
				AND (:scope = '[]' OR in_scope(scope, :scope, 'node'))
				AND (instr(lower_text(id), :query) OR instr(lower_text(label), :query) OR instr(lower_text(name), :query)
					OR instr(lower_text(type), :query) OR instr(lower_text(description), :query))
			ORDER BY CASE
				WHEN lower_text(label) = :query THEN 0
				WHEN lower_text(name) = :query THEN 1
				WHEN instr(lower_text(label), :query) = 1 THEN 2
				WHEN instr(lower_text(name), :query) = 1 THEN 3
				ELSE 4 END, label, id
			LIMIT :limit`,
			{ query: text, type: compactString(type), scope: JSON.stringify(scopeFilterEntries(scope, "node")), limit: clamp(limit, 20, 100) },
		);
	}

	// Full-text search (BM25 is SQLite's scoring; a smaller bm25() is better). Finds nothing when the search by words is
	// switched off.
	async textSearchNodes(words: string[], limit: number, { type = "", scope = "", nameWeight = 1 }: TextSearchOptions & { type?: string } = {}): Promise<GraphNode[]> {
		if (!this.hasWordIndex || words.length === 0) {
			return [];
		}
		return this.selectNodes(
			`JOIN node_words ON node_words.node_id = nodes.id
			WHERE node_words MATCH :query AND (:type = '' OR type = :type) AND (:scope = '[]' OR in_scope(scope, :scope, 'node'))
			ORDER BY bm25(node_words, 0, 0, :nameWeight, 1), nodes.id LIMIT :limit`,
			{ query: anyWord(words), type: compactString(type), scope: JSON.stringify(scopeFilterEntries(scope, "node")), nameWeight, limit },
		);
	}

	async textSearchRelations(words: string[], limit: number, { relation = "", scope = "", nameWeight = 1 }: TextSearchOptions & { relation?: string } = {}): Promise<GraphRelation[]> {
		if (!this.hasWordIndex || words.length === 0) {
			return [];
		}
		return this.selectRelations(
			`JOIN relation_words ON relation_words.relation_id = relations.id
			WHERE relation_words MATCH :query AND (:relation = '' OR relation = :relation) AND (:scope = '[]' OR in_scope(scope, :scope, 'relation'))
			ORDER BY bm25(relation_words, 0, 0, :nameWeight, 1), relations.id LIMIT :limit`,
			{ query: anyWord(words), relation: compactString(relation), scope: JSON.stringify(scopeFilterEntries(scope, "relation")), nameWeight, limit },
		);
	}

	// ---------- Writes ----------

	// Applies a whole payload in ONE transaction: relation deletes, node deletes, node upserts, relation upserts.
	// Either everything is committed or nothing is. Deletes of items that are already gone are no-ops, so applying the
	// same payload again is safe. Returns what was actually stored: a blank text keeps the stored one, and a scope
	// replaces only the dimensions it states.
	async applyGraph(graphPayload: GraphPayload): Promise<StoredGraph> {
		return inTransaction(this.db, () => {
			const now = this.now();
			const nodes: GraphNode[] = [];
			const relations: GraphRelation[] = [];
			const deletedNodeIds = new Set<string>();
			const deletedRelationIds = new Set((graphPayload.relationDeletes ?? []).map(({ id }) => id));

			this.removeRelations([...deletedRelationIds]);
			for (const { id } of graphPayload.nodeDeletes ?? []) {
				deletedNodeIds.add(id);
				this.removeNode(id).forEach((relationId) => deletedRelationIds.add(relationId));
			}
			for (const node of graphPayload.nodes ?? []) {
				const existing = this.selectNodes("WHERE id = :id", { id: node.id })[0];
				const stored = {
					id: node.id,
					label: compactString(node.label),
					name: compactString(node.name),
					type: compactString(node.type),
					description: compactString(node.description) || existing?.description || "",
					scope: mergeScope(existing?.scope, node.scope),
					createdAt: existing?.createdAt ?? now,
					updatedAt: now,
				};
				this.putNode(stored);
				nodes.push(stored);
			}
			for (const relation of graphPayload.relations ?? []) {
				// Endpoints are checked before apply; a missing one here means the graph changed meanwhile.
				if (!this.bothExist(relation)) {
					throw httpError(`Relation ${relation.sourceId} -> ${relation.targetId} was not stored: an endpoint node does not exist.`, 409);
				}
				const existing = this.selectRelations("WHERE id = :id", { id: relation.id })[0];
				const stored = {
					id: relation.id,
					sourceId: relation.sourceId,
					targetId: relation.targetId,
					relation: compactString(relation.relation),
					information: compactString(relation.information) || existing?.information || "",
					description: compactString(relation.description) || existing?.description || "",
					scope: mergeScope(existing?.scope, relation.scope),
					createdAt: existing?.createdAt ?? now,
					updatedAt: now,
				};
				this.putRelation(stored);
				relations.push(stored);
			}
			this.indexWords({ nodes, relations });

			return { nodes, relations, deletedNodeIds: [...deletedNodeIds], deletedRelationIds: [...deletedRelationIds] };
		});
	}

	bothExist({ sourceId, targetId }: Pick<GraphRelation, "sourceId" | "targetId">): boolean {
		const row = this.db.prepare("SELECT (SELECT count(*) FROM nodes WHERE id = ?) AND (SELECT count(*) FROM nodes WHERE id = ?) AS found").get(sourceId, targetId) as Row;
		return Number(row.found) === 1;
	}

	// Writes the node exactly as given.
	async upsertNode(node: GraphNode): Promise<GraphNode> {
		return inTransaction(this.db, () => {
			const now = this.now();
			const stored = {
				id: node.id,
				label: compactString(node.label),
				name: compactString(node.name),
				type: compactString(node.type),
				description: compactString(node.description),
				scope: parseScope(node.scope),
				createdAt: this.selectNodes("WHERE id = :id", { id: node.id })[0]?.createdAt ?? now,
				updatedAt: now,
			};
			this.putNode(stored);
			this.indexWords({ nodes: [stored] });
			return stored;
		});
	}

	async deleteNode(nodeId: string): Promise<{ nodeId: string; relationIds: string[] }> {
		return inTransaction(this.db, () => ({ nodeId, relationIds: this.removeNode(nodeId) }));
	}

	// Writes the relation exactly as given. With `replaceId` (a direct edit that changed the relation's id), the old
	// relation is deleted in the same transaction, so a failed write never loses it. The earliest createdAt of the
	// replaced relations is kept.
	async upsertRelation(relation: GraphRelation, { replaceId = "" }: { replaceId?: string } = {}): Promise<GraphRelation> {
		return inTransaction(this.db, () => {
			if (!this.bothExist(relation)) {
				throw httpError("Source or target node was not found.", 404);
			}
			const now = this.now();
			const replacedIds = unique([relation.id, replaceId]);
			const replaced = this.selectRelations("WHERE id IN (SELECT value FROM json_each(:ids)) ORDER BY created_at", { ids: JSON.stringify(replacedIds) });
			const stored = {
				id: relation.id,
				sourceId: relation.sourceId,
				targetId: relation.targetId,
				relation: compactString(relation.relation),
				information: compactString(relation.information),
				description: compactString(relation.description),
				scope: parseScope(relation.scope),
				createdAt: replaced[0]?.createdAt ?? now,
				updatedAt: now,
			};
			this.removeRelations(replacedIds);
			this.putRelation(stored);
			this.indexWords({ relations: [stored] });
			return stored;
		});
	}

	async deleteRelation(relationId: string): Promise<{ relationId: string }> {
		if (inTransaction(this.db, () => this.removeRelations([relationId])) === 0) {
			throw httpError("Relation was not found.", 404);
		}
		return { relationId };
	}

	// ---------- Admin ----------

	async deleteAllKnowledge(): Promise<{ deletedNodes: number; deletedRelations: number }> {
		return inTransaction(this.db, () => {
			const deletedRelations = Number(this.db.prepare("DELETE FROM relations").run().changes);
			const deletedNodes = Number(this.db.prepare("DELETE FROM nodes").run().changes);
			if (this.hasWordIndex) {
				this.nodeIndex.clear();
				this.relationIndex.clear();
			}
			return { deletedNodes, deletedRelations };
		});
	}

	// Admin restore into an emptied graph: writes nodes and relations exactly as backed up, timestamps included, in one
	// transaction, so a failed restore leaves the graph empty instead of half written.
	async restoreGraph({ nodes = [], relations = [] }: { nodes?: GraphNode[]; relations?: GraphRelation[] }): Promise<GraphSlice> {
		return inTransaction(this.db, () => {
			const now = this.now();
			const storedNodes = nodes.map((node) => ({
				id: node.id,
				label: compactString(node.label),
				name: compactString(node.name),
				type: compactString(node.type),
				description: compactString(node.description),
				scope: parseScope(node.scope),
				createdAt: node.createdAt ?? now,
				updatedAt: node.updatedAt ?? node.createdAt ?? now,
			}));
			storedNodes.forEach((node) => this.putNode(node));
			const complete = relations.filter((relation) => this.bothExist(relation));
			if (complete.length !== relations.length) {
				throw httpError(`Only ${complete.length} of ${relations.length} relations found their endpoints; nothing was restored.`, 409);
			}
			const storedRelations = relations.map((relation) => ({
				id: relation.id,
				sourceId: relation.sourceId,
				targetId: relation.targetId,
				relation: compactString(relation.relation),
				information: compactString(relation.information),
				description: compactString(relation.description),
				scope: parseScope(relation.scope),
				createdAt: relation.createdAt ?? now,
				updatedAt: relation.updatedAt ?? relation.createdAt ?? now,
			}));
			storedRelations.forEach((relation) => this.putRelation(relation));
			const restored = { nodes: storedNodes, relations: storedRelations };
			this.indexWords(restored);
			return restored;
		});
	}

	// Every node and relation id, for the admin consistency check against the vector index.
	async listIds(): Promise<{ nodeIds: string[]; relationIds: string[] }> {
		const ids = (table: string): string[] => (this.db.prepare(`SELECT id FROM ${table}`).all() as Row[]).map((row) => String(row.id));
		return { nodeIds: ids("nodes"), relationIds: ids("relations") };
	}

	async getDatabaseInfo(): Promise<DatabaseInfo> {
		const { version } = this.db.prepare("SELECT sqlite_version() AS version").get() as Row;
		const indexes = this.db.prepare("SELECT name FROM sqlite_master WHERE (type = 'index' AND sql IS NOT NULL) OR sql LIKE 'CREATE VIRTUAL TABLE%' ORDER BY name").all() as Row[];
		return {
			name: "SQLite",
			version: String(version),
			database: this.filePath,
			indexes: indexes.map(({ name }) => ({ name })),
		};
	}

	// For `npm run kg:test-db`: writes a node and finds it, then takes it back.
	async smokeTest(): Promise<void> {
		const id = "node:kg_poc_smoke";
		const rollBack = new Error("roll back");
		try {
			inTransaction(this.db, () => {
				const now = this.now();
				this.putNode({ id: `${id}_${Date.now()}`, name: "kg_poc_smoke", label: "KG POC Smoke", type: "smoke_test", description: "", scope: [], createdAt: now, updatedAt: now });
				if (this.selectNodes("WHERE type = 'smoke_test'").length === 0) {
					throw new Error("The SQLite smoke node was not readable after write.");
				}
				throw rollBack;
			});
		} catch (error) {
			if (error !== rollBack) {
				throw error;
			}
		}
	}

	async close(): Promise<void> {
		if (this.db.isOpen) {
			this.db.close();
		}
	}
}

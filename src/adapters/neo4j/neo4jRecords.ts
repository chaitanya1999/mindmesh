import neo4j from "neo4j-driver";
import type { Node, QueryResult, Relationship } from "neo4j-driver";
import type { GraphNode, GraphRelation } from "../../core/contracts/records.ts";
import { parseScope, scopeByDimension } from "../../core/contracts/scope.ts";
import type { ScopeInput } from "../../core/contracts/scope.ts";
import { searchTokens } from "../../shared/searchWords.ts";

// Neo4j values -> MindMesh records and plain JSON, and the scope rules written as Cypher. Used by Neo4jGraphStore.

// What the full-text indexes read: the words of a record, split by searchTokens() instead of by Neo4j. Two derived
// properties on every node and relation, written with the record and never returned with it.
export interface SearchProperties {
	searchNames: string;
	searchText: string;
}

function searchProperties(names: unknown[], text: unknown[]): SearchProperties {
	return { searchNames: searchTokens(names.join(" ")).join(" "), searchText: searchTokens(text.join(" ")).join(" ") };
}

export function nodeSearchProperties(node: Pick<GraphNode, "name" | "label" | "description">): SearchProperties {
	return searchProperties([node.name, node.label], [node.description]);
}

// The endpoints by name: an id is "node:<name>" and never changes.
export function relationSearchProperties(relation: Pick<GraphRelation, "sourceId" | "relation" | "targetId" | "information" | "description">): SearchProperties {
	const name = (nodeId: string): string => String(nodeId ?? "").replace(/^node:/, "");
	return searchProperties([name(relation.sourceId), relation.relation, name(relation.targetId)], [relation.information, relation.description]);
}

function recordProperties(properties: Record<string, unknown>): Record<string, unknown> {
	const { searchNames, searchText, ...rest } = toPlainValue(properties) as Record<string, unknown>;
	return rest;
}

// Neo4j values as plain JSON: integers as numbers, nodes and relationships as their properties.
export function toPlainValue(value: unknown): unknown {
	if (neo4j.isInt(value)) {
		return neo4j.integer.inSafeRange(value) ? neo4j.integer.toNumber(value) : neo4j.integer.toString(value);
	}
	if (neo4j.isNode(value)) {
		return { labels: value.labels, ...recordProperties(value.properties) };
	}
	if (neo4j.isRelationship(value)) {
		return { type: value.type, ...recordProperties(value.properties) };
	}
	if (neo4j.isPath(value)) {
		return {
			nodes: [value.start, ...value.segments.map((segment) => segment.end)].map(toPlainValue),
			relationships: value.segments.map((segment) => toPlainValue(segment.relationship)),
		};
	}
	if (Array.isArray(value)) {
		return value.map(toPlainValue);
	}
	if (value && typeof value === "object") {
		// Temporal and spatial values print as their Cypher literal.
		if (value.constructor && value.constructor !== Object) {
			return String(value);
		}
		return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, toPlainValue(item)]));
	}
	return value;
}

export function formatNode(node: Node): GraphNode {
	return {
		id: node.properties.id,
		label: node.properties.label,
		name: node.properties.name,
		type: node.properties.type,
		description: node.properties.description ?? "",
		scope: parseScope(node.properties.scope),
		createdAt: node.properties.createdAt,
		updatedAt: node.properties.updatedAt,
	};
}

export function formatRelationship(relationship: Relationship): GraphRelation {
	return {
		id: relationship.properties.id,
		sourceId: relationship.properties.sourceId,
		targetId: relationship.properties.targetId,
		relation: relationship.properties.relation,
		information: relationship.properties.information ?? "",
		description: relationship.properties.description ?? "",
		scope: parseScope(relationship.properties.scope),
		createdAt: relationship.properties.createdAt,
		updatedAt: relationship.properties.updatedAt,
	};
}

export function formatRelationshipWithEndpoints(relationship: Relationship, sourceId: string, targetId: string): GraphRelation {
	return {
		...formatRelationship(relationship),
		sourceId,
		targetId,
	};
}

// Rows of plain values (SHOW CONSTRAINTS, SHOW INDEXES).
export function plainRows(result: QueryResult): Record<string, unknown>[] {
	return result.records.map((record) => Object.fromEntries(record.keys.map((key) => [key, toPlainValue(record.get(key))])));
}


// Cypher condition for the scope filter on the node or relation bound to `variable`. `parameter` holds
// scopeFilterEntries() for that kind ("dimension:value", one per dimension; an empty list disables the filter).
// Each filtered dimension matches when the item states no value for it or states the filtered one.
export function scopeCondition(variable: string, parameter = "nodeScopeFilter"): string {
	return `all(f IN $${parameter} WHERE f IN coalesce(${variable}.scope, []) OR none(s IN coalesce(${variable}.scope, []) WHERE split(s, ":")[0] = split(f, ":")[0]))`;
}

// Cypher expression for a payload apply: the dimensions `$scope` states replace the stored ones, the others are
// kept (`$scopeDimensions` lists the stated dimensions).
export function mergedScope(variable: string): string {
	return `CASE WHEN size($scope) = 0 THEN ${variable}.scope ELSE [s IN coalesce(${variable}.scope, []) WHERE NOT split(s, ":")[0] IN $scopeDimensions] + $scope END`;
}

export function scopeParameters(scope: ScopeInput): { scope: string[]; scopeDimensions: string[] } {
	const entries = parseScope(scope);
	return { scope: entries, scopeDimensions: [...scopeByDimension(entries).keys()] };
}

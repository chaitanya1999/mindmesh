// What a graph store indexes for the search by words, the same in every store: the texts that count as a record's name
// (a match there counts `nameWeight` times) and the rest. The store splits them with searchTokens() (src/shared).

import type { GraphNode, GraphRelation } from "./records.ts";

export interface SearchTexts {
	names: string;
	text: string;
}

function join(values: unknown[]): string {
	return values.map((value) => String(value ?? "")).join(" ");
}

export function nodeSearchTexts(node: Pick<GraphNode, "name" | "label" | "description">): SearchTexts {
	return { names: join([node.name, node.label]), text: join([node.description]) };
}

// The endpoints by name: an id is "node:<name>" and never changes.
export function relationSearchTexts(relation: Pick<GraphRelation, "sourceId" | "relation" | "targetId" | "information" | "description">): SearchTexts {
	const name = (nodeId: string): string => String(nodeId ?? "").replace(/^node:/, "");
	return {
		names: join([name(relation.sourceId), relation.relation, name(relation.targetId)]),
		text: join([relation.information, relation.description]),
	};
}

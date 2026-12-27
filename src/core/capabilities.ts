// Which optional features the configured stores support. A feature counts only when the store declares it
// (`capabilities`) and has its methods, so a declaration cannot promise a method that is not there.

import type { GraphStore, SearchStore } from "./contracts/stores.ts";

export interface Capabilities {
	cypher: boolean;
	paths: boolean;
	vectorSearch: boolean;
	vectorInspection: boolean;
}

export type Capability = keyof Capabilities;

type MaybeStore<T> = (Partial<T> & { capabilities?: object }) | null | undefined;

function declares(store: MaybeStore<unknown>, name: string, ...methods: string[]): boolean {
	const record = store as Record<string, unknown> | null | undefined;
	const declared = store?.capabilities as Record<string, unknown> | undefined;
	return declared?.[name] === true && methods.every((method) => typeof record?.[method] === "function");
}

export function storeCapabilities(graphStore: MaybeStore<GraphStore>, vectorStore: MaybeStore<SearchStore>): Capabilities {
	return {
		cypher: declares(graphStore, "cypher", "runReadOnlyQuery"),
		paths: declares(graphStore, "paths", "findPaths"),
		vectorSearch: declares(vectorStore, "vectorSearch", "queryNodes"),
		vectorInspection: declares(vectorStore, "vectorInspection", "listCollectionsWithCounts", "queryCollections"),
	};
}

const REFUSALS: Record<Capability, string> = {
	cypher: "Cypher queries are not supported by the configured stores.",
	paths: "Path search is not supported by the configured stores.",
	vectorSearch: "There are no vectors: the search by meaning is switched off (search.vector in config.json).",
	vectorInspection: "Vector index inspection is not supported by the configured stores.",
};

// Throws a 501 error when a feature is not supported by the configured stores. `expose`: the API shows the
// message, which tells the user what is missing, instead of a generic server error.
export function requireCapability(capabilities: Capabilities, name: Capability): void {
	if (!capabilities[name]) {
		throw Object.assign(new Error(REFUSALS[name]), { status: 501, expose: true });
	}
}

import type { SearchConfig } from "../contracts/config.ts";

// How MindMesh searches: config.json `search`. "By words" is BM25 (graph store and app data store), "by meaning" the
// vectors (vector store).
export interface SearchSettings {
	// Which searches run. At least one does.
	bm25: boolean;
	vector: boolean;
	// Hits taken from each search before merging.
	candidates: number;
	// Share of the places that go to what only the search by words found (rankFusion.ts).
	bm25Share: number;
	// RRF constant (rankFusion.ts): smaller favours the top ranks more.
	rrfK: number;
	// Inside the search by words, how many times more a match in the name counts than one in the description.
	nameWeight: number;
}

function switchValue(name: string, value: unknown): boolean {
	if (value !== undefined && typeof value !== "boolean") {
		throw new Error(`search.${name} in config.json must be true or false (got ${JSON.stringify(value)}).`);
	}
	return value ?? true;
}

// Checked at startup (createMindMesh()), so a wrong value stops MindMesh with a message instead of searching badly.
export function searchSettings(config: SearchConfig | null = {}): SearchSettings {
	const bm25 = switchValue("bm25", config?.bm25);
	const vector = switchValue("vector", config?.vector);
	if (!bm25 && !vector) {
		throw new Error("search.bm25 and search.vector are both false in config.json. Switch at least one on: without a search, Ask finds nothing and ingest creates duplicates of existing nodes.");
	}
	const bm25Share = config?.bm25Share ?? 0.5;
	if (typeof bm25Share !== "number" || !(bm25Share >= 0 && bm25Share <= 1)) {
		throw new Error(`search.bm25Share in config.json must be a number from 0 to 1 (got ${JSON.stringify(bm25Share)}).`);
	}
	return {
		bm25,
		vector,
		candidates: config?.candidates ?? 20,
		bm25Share,
		rrfK: config?.rrfK ?? 60,
		nameWeight: config?.nameWeight ?? 1.5,
	};
}

import type { SearchConfig } from "../contracts/config.ts";

// How the search by words (BM25) and the search by meaning (vectors) are merged: config.json `search`.
export interface SearchSettings {
	// Hits taken from each search before merging.
	candidates: number;
	// RRF constant (rankFusion.ts): smaller favours the top ranks more.
	rrfK: number;
	// Weight of each search's list; only their ratio matters.
	textWeight: number;
	vectorWeight: number;
	// Inside the search by words, how many times more a match in the name counts than one in the description.
	nameWeight: number;
}

export function searchSettings(config: SearchConfig | null = {}): SearchSettings {
	return {
		candidates: config?.candidates ?? 20,
		rrfK: config?.rrfK ?? 60,
		textWeight: config?.textWeight ?? 1.25,
		vectorWeight: config?.vectorWeight ?? 1,
		nameWeight: config?.nameWeight ?? 1.5,
	};
}

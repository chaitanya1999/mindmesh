import type { SearchConfig } from "../contracts/config.ts";
import type { MatchedBy } from "../contracts/records.ts";
import type { ScopeInput } from "../contracts/scope.ts";
import type { GraphStore, IndexHit, SearchStore } from "../contracts/stores.ts";
import { searchWords } from "../../shared/searchWords.ts";
import { mergeRankings } from "./rankFusion.ts";
import { searchSettings } from "./searchSettings.ts";
import type { SearchSettings } from "./searchSettings.ts";

// A node or relation found by GraphSearch. `distance` is null when only the search by words found it.
export interface GraphHit {
	id: string;
	metadata: Record<string, unknown>;
	distance: number | null;
	matchedBy: MatchedBy[];
}

// The one search over approved nodes and relations, used by Ask, ingest and the MCP read tools. The graph store
// searches by words (BM25), the vector store by meaning; the two lists are merged by rank. A search that config.json
// switches off is not asked; one that is on must answer: when it fails, the whole search fails. The graph store owns the text, so its index is always current; vector hits can be
// stale, and callers read the records from the graph.
export class GraphSearch {
	graphStore: Pick<GraphStore, "textSearchNodes" | "textSearchRelations">;
	vectorStore: Pick<SearchStore, "queryNodes" | "queryRelations">;
	settings: SearchSettings;

	constructor({ graphStore, vectorStore, settings }: { graphStore: GraphSearch["graphStore"]; vectorStore: GraphSearch["vectorStore"]; settings?: SearchConfig }) {
		this.graphStore = graphStore;
		this.vectorStore = vectorStore;
		this.settings = searchSettings(settings);
	}

	// The `limit` best nodes for the text, best first. `type` and `scope` apply to both searches.
	async searchNodes(query: string, limit: number, { type = "", scope = "" }: { type?: string; scope?: ScopeInput } = {}): Promise<GraphHit[]> {
		const { bm25, vector, candidates, nameWeight } = this.settings;
		const count = Math.max(limit, candidates);
		const [byText, byMeaning] = await Promise.all([
			bm25 ? this.graphStore.textSearchNodes(searchWords(query), count, { type, scope, nameWeight }) : [],
			vector ? this.vectorStore.queryNodes(query, count, { type, scope }) : [],
		]);
		return this.merge(byText.map((node) => ({ id: node.id, metadata: { label: node.label, name: node.name, type: node.type } })), byMeaning, limit);
	}

	async searchRelations(query: string, limit: number, { relation = "", scope = "" }: { relation?: string; scope?: ScopeInput } = {}): Promise<GraphHit[]> {
		const { bm25, vector, candidates, nameWeight } = this.settings;
		const count = Math.max(limit, candidates);
		const [byText, byMeaning] = await Promise.all([
			bm25 ? this.graphStore.textSearchRelations(searchWords(query), count, { relation, scope, nameWeight }) : [],
			vector ? this.vectorStore.queryRelations(query, count, { relation, scope }) : [],
		]);
		return this.merge(byText.map((item) => ({ id: item.id, metadata: { relation: item.relation, sourceId: item.sourceId, targetId: item.targetId } })), byMeaning, limit);
	}

	merge(byText: Pick<IndexHit, "id" | "metadata">[], byMeaning: IndexHit[], limit: number): GraphHit[] {
		const { rrfK, bm25Share } = this.settings;
		const textHits = new Map(byText.map((hit) => [hit.id, hit]));
		const vectorHits = new Map(byMeaning.map((hit) => [hit.id, hit]));
		const ids = mergeRankings([...textHits.keys()], [...vectorHits.keys()], { limit, k: rrfK, bm25Share });
		return ids.map((id) => ({
			id,
			metadata: textHits.get(id)?.metadata ?? vectorHits.get(id)?.metadata ?? {},
			distance: vectorHits.get(id)?.distance ?? null,
			matchedBy: [...(textHits.has(id) ? ["text" as const] : []), ...(vectorHits.has(id) ? ["meaning" as const] : [])],
		}));
	}
}

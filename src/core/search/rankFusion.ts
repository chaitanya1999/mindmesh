// One result list of a search, best first. `weight`: how much the list counts against the others.
export interface RankedList {
	ids: string[];
	weight: number;
}

// Merges result lists by rank (reciprocal rank fusion, RRF): an id scores weight / (k + rank) in each list that has
// it. Only ranks are used, so lists from different systems merge although their scores are not comparable. A smaller
// `k` favours the top ranks more.
// The first hit of every list is always kept. Plain RRF would drop an exact name that only one search finds (1st in
// one list scores 1/61) behind ids that both lists rank low (20th in both scores 2/80).
export function fuseRankings(lists: RankedList[], { limit, k }: { limit: number; k: number }): string[] {
	const scores = new Map<string, number>();
	for (const { ids, weight } of lists) {
		[...new Set(ids)].forEach((id, index) => scores.set(id, (scores.get(id) ?? 0) + weight / (k + index + 1)));
	}
	// Equal scores keep the order the ids were first seen in.
	const ranked = [...scores].sort((left, right) => right[1] - left[1]).map(([id]) => id);
	const firstHits = new Set(lists.map((list) => list.ids[0]));
	const kept = new Set(ranked.filter((id) => firstHits.has(id)).slice(0, limit));
	for (const id of ranked) {
		if (kept.size >= limit) {
			break;
		}
		kept.add(id);
	}
	return ranked.filter((id) => kept.has(id));
}

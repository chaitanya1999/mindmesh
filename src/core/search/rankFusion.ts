// Merges the results of the two searches, best first, and keeps `limit` of them. Only ranks are used, because the
// scores of different systems are not comparable.
// 1. The first hit of each search is always kept: an exact name that only one search finds must not be lost.
// 2. What both searches found comes next.
// 3. `bm25Share` divides the places that are left between what only one of them found (0.6: 60% to the search by
//    words). Places one search cannot fill go to the other.
// The order is reciprocal rank fusion (RRF): an id scores 1 / (k + rank) in each list that has it. A smaller `k`
// favours an id that one search ranks at the top over one that both rank in the middle.
export function mergeRankings(byWords: string[], byMeaning: string[], { limit, k, bm25Share }: { limit: number; k: number; bm25Share: number }): string[] {
	const words = new Set(byWords);
	const meaning = new Set(byMeaning);
	const scores = new Map<string, number>();
	for (const list of [words, meaning]) {
		[...list].forEach((id, index) => scores.set(id, (scores.get(id) ?? 0) + 1 / (k + index + 1)));
	}
	// Equal scores keep the order the ids were first seen in: words first.
	const ranked = [...scores].sort((left, right) => right[1] - left[1]).map(([id]) => id);

	const kept = new Set<string>();
	const keep = (ids: string[]): void => {
		for (const id of ids) {
			if (kept.size >= limit) {
				return;
			}
			kept.add(id);
		}
	};
	const inBoth = (id: string): boolean => words.has(id) && meaning.has(id);
	keep(ranked.filter((id) => id === byWords[0] || id === byMeaning[0]));
	keep(ranked.filter(inBoth));

	const places = Math.max(0, limit - [...kept].filter(inBoth).length);
	const wordPlaces = Math.round(places * bm25Share);
	keep([...words].filter((id) => !inBoth(id)).slice(0, wordPlaces));
	keep([...meaning].filter((id) => !inBoth(id)).slice(0, places - wordPlaces));
	keep(ranked);
	return ranked.filter((id) => kept.has(id));
}

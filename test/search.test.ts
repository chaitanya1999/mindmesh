// The search helpers: text -> words, merging the two result lists, and the settings.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mergeRankings } from "../src/core/search/rankFusion.ts";
import { searchSettings } from "../src/core/search/searchSettings.ts";
import { searchTokens, searchWords } from "../src/shared/searchWords.ts";

describe("searchWords", () => {
	it("keeps a name whole and adds its parts, however it is written", () => {
		assert.deepEqual(searchWords("AccountHelper"), ["accounthelper", "account", "helper"]);
		assert.deepEqual(searchWords("apex_account_helper"), ["apex_account_helper", "apex", "account", "helper"]);
		assert.deepEqual(searchWords("Account Helper"), ["account", "helper"]);
		assert.deepEqual(searchWords("HTTPServer APIs"), ["httpserver", "http", "server", "apis"]);
	});

	it("splits field references and error codes at their punctuation", () => {
		assert.deepEqual(searchWords("Invoice__c.Status__c"), ["invoice__c", "invoice", "status__c", "status"]);
		assert.deepEqual(searchWords("PRM-4012"), ["prm", "4012"]);
	});

	it("no part is a single letter: at the start it stays with the next part, elsewhere it is dropped", () => {
		assert.deepEqual(searchWords("OAuthToken"), ["oauthtoken", "oauth", "token"]);
		assert.deepEqual(searchWords("eBay iPhone15Pro xAxis"), ["ebay", "iphone15pro", "iphone15", "pro", "xaxis"]);
		assert.deepEqual(searchWords("PlanB x_axis"), ["planb", "plan", "x_axis", "axis"]);
		assert.deepEqual(searchWords("Step_2 3DModel"), ["step_2", "step", "2", "3dmodel", "3", "model"], "single digits stay");
	});

	it("drops common words and query syntax, and repeats a word only once", () => {
		assert.deepEqual(searchWords("What's the \"Permit API\" (and why does the permit fail)?"), ["permit", "api", "fail"]);
		assert.deepEqual(searchWords("AND OR NOT * ~ ^ : \\ { }"), ["and", "or", "not"], "only common words: they are kept");
		assert.deepEqual(searchWords(" ?! "), []);
		assert.deepEqual(searchWords(null), []);
	});

	it("reads other scripts", () => {
		assert.deepEqual(searchWords("Prüfung für Müller"), ["prüfung", "für", "müller"]);
	});

	it("searchTokens keeps repeats and common words, for the index", () => {
		assert.deepEqual(searchTokens("The permit is the permit"), ["the", "permit", "is", "the", "permit"]);
	});
});

describe("mergeRankings", () => {
	const ids = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => `${prefix}${index}`);
	const merge = (words: string[], meaning: string[], limit: number, bm25Share = 0.5, k = 60) => mergeRankings(words, meaning, { limit, k, bm25Share });
	const count = (merged: string[], prefix: string) => merged.filter((id) => id.startsWith(prefix)).length;

	it("ranks what both searches find above what one finds", () => {
		assert.deepEqual(merge(["a", "b", "c"], ["b", "d"], 10), ["b", "a", "d", "c"]);
	});

	it("divides the places between the searches by bm25Share, whatever the limit", () => {
		const shares = (bm25Share: number) => [5, 15, 25].map((limit) => {
			const merged = merge(ids("w", 25), ids("m", 25), limit, bm25Share);
			assert.equal(merged.length, limit);
			return [count(merged, "w"), count(merged, "m")];
		});
		assert.deepEqual(shares(0.5), [[3, 2], [8, 7], [13, 12]]);
		assert.deepEqual(shares(0.6), [[3, 2], [9, 6], [15, 10]]);
		assert.deepEqual(shares(0.2), [[1, 4], [3, 12], [5, 20]]);
		assert.deepEqual(shares(1), [[4, 1], [14, 1], [24, 1]], "the first hit of each search is always kept");
		assert.deepEqual(shares(0), [[1, 4], [1, 14], [1, 24]]);
	});

	it("the share applies to the places left after what both found", () => {
		const merged = merge(["both0", "both1", "both2", ...ids("w", 10)], ["both0", "both1", "both2", ...ids("m", 10)], 9);
		assert.deepEqual([count(merged, "both"), count(merged, "w"), count(merged, "m")], [3, 3, 3]);
	});

	it("one search takes the places the other cannot fill", () => {
		assert.equal(count(merge(ids("w", 20), ["m0"], 10), "w"), 9);
		assert.equal(count(merge(["w0"], ids("m", 20), 10), "m"), 9);
		assert.deepEqual(merge([], ["a", "b"], 5), ["a", "b"], "also when the other is switched off");
		assert.deepEqual(merge(["a", "b"], [], 5, 0), ["a", "b"]);
	});

	it("keeps the first hit of each search, even when both found enough to fill every place", () => {
		const shared = ids("shared", 20);
		const merged = merge(shared, ["exact", ...shared], 5);
		assert.equal(merged.length, 5);
		assert.ok(merged.includes("exact"));
		assert.equal(merged[0], "shared0");
	});

	it("a smaller k favours the top ranks", () => {
		const lists = [["top", "x", "both"], ["y", "z", "both"]] as const;
		assert.equal(merge([...lists[0]], [...lists[1]], 5)[0], "both");
		assert.equal(merge([...lists[0]], [...lists[1]], 5, 0.5, 0.5)[0], "top");
	});

	it("handles empty lists, repeats and small limits", () => {
		assert.deepEqual(merge([], [], 5), []);
		assert.deepEqual(merge(["a", "a", "b"], [], 5), ["a", "b"]);
		assert.deepEqual(merge(["a"], ["b"], 1), ["a"]);
		assert.deepEqual(merge(["a"], ["b"], 0), []);
	});
});

describe("searchSettings", () => {
	it("has defaults: both searches on, half of the places each", () => {
		const defaults = { bm25: true, vector: true, candidates: 20, bm25Share: 0.5, rrfK: 60, nameWeight: 1.5 };
		assert.deepEqual(searchSettings(), defaults);
		assert.deepEqual(searchSettings(null), defaults);
		assert.deepEqual(searchSettings({ vector: false, bm25Share: 0 }), { ...defaults, vector: false, bm25Share: 0 });
	});

	it("refuses both searches off, and values of the wrong kind", () => {
		assert.throws(() => searchSettings({ bm25: false, vector: false }), /search\.bm25 and search\.vector are both false/);
		assert.throws(() => searchSettings({ vector: "false" as unknown as boolean }), /search\.vector in config\.json must be true or false \(got "false"\)/);
		for (const bm25Share of [1.5, -0.1, Number.NaN, "0.5" as unknown as number]) {
			assert.throws(() => searchSettings({ bm25Share }), /search\.bm25Share in config\.json must be a number from 0 to 1/);
		}
	});
});

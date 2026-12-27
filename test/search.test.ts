// The search helpers: text -> words, and merging result lists by rank.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fuseRankings } from "../src/core/search/rankFusion.ts";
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

describe("fuseRankings", () => {
	const list = (ids: string[], weight = 1) => ({ ids, weight });

	it("ranks what both lists find above what one list finds", () => {
		assert.deepEqual(fuseRankings([list(["a", "b", "c"]), list(["b", "d"])], { limit: 10, k: 60 }), ["b", "a", "d", "c"]);
	});

	it("keeps the first hit of each list, where plain RRF would drop it", () => {
		const shared = Array.from({ length: 20 }, (_, index) => `shared${index}`);
		const fused = fuseRankings([list(shared), list(["exact", ...shared])], { limit: 5, k: 60 });
		assert.equal(fused.length, 5);
		assert.ok(fused.includes("exact"));
		assert.equal(fused[0], "shared0");
	});

	it("applies the weights", () => {
		assert.deepEqual(fuseRankings([list(["a", "b"], 1), list(["c", "d"], 2)], { limit: 4, k: 60 }), ["c", "d", "a", "b"]);
	});

	it("a smaller k favours the top ranks", () => {
		const lists = [list(["top", "x", "both"]), list(["y", "z", "both"])];
		assert.equal(fuseRankings(lists, { limit: 1, k: 60 })[0], "top", "with room for one, a first hit wins");
		assert.equal(fuseRankings(lists, { limit: 5, k: 60 })[0], "both");
		assert.equal(fuseRankings(lists, { limit: 5, k: 0.5 })[0], "top");
	});

	it("handles empty lists, repeats and small limits", () => {
		assert.deepEqual(fuseRankings([list([]), list([])], { limit: 5, k: 60 }), []);
		assert.deepEqual(fuseRankings([list(["a", "a", "b"]), list([])], { limit: 5, k: 60 }), ["a", "b"]);
		assert.equal(fuseRankings([list(["a"]), list(["b"])], { limit: 1, k: 60 }).length, 1);
		assert.deepEqual(fuseRankings([list(["a"])], { limit: 0, k: 60 }), []);
	});
});

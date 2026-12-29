// Text -> the words full-text search (BM25) compares. Both sides use it, so a store's own tokenizer does not decide
// what is found: tokenizers disagree on underscores, dots and camel case (Neo4j keeps `apex_account_helper` and
// `Invoice__c.Status__c` as one word each, SQLite splits both).
// Changing how words are split means refreshing the words already stored: raise WORDS_VERSION in
// src/adapters/sqlite/wordIndex.ts, and rewrite searchNames / searchText on the nodes and relations in Neo4j, which
// are otherwise filled only when they are missing.

// Words too common to say anything about a question.
const COMMON_WORDS = new Set((
	"a an and are as at be been but by can could did do does for from had has have he her his how i if in into is it its"
	+ " me my no not of on or our she should so than that the their them then there these they this those to us was we"
	+ " were what when where which who whom whose why will with would you your"
).split(" "));

// "AccountHelper" -> Account, Helper; "apex_account_helper" -> apex, account, helper; "HTTPServer" -> HTTP, Server.
// No part is a single letter: at the start of a name it stays with the next part ("OAuthToken" -> OAuth, Token),
// anywhere else it is dropped ("Invoice__c" -> Invoice). Single digits stay.
function wordParts(word: string): string[] {
	return word.split("_").flatMap((segment) => {
		const [first = "", second, ...rest] = segment
			.replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1_$2")
			.replace(/(\p{Lu})(\p{Lu}\p{Ll}{2})/gu, "$1_$2")
			.split("_");
		if (second === undefined) {
			return [first];
		}
		return /^\p{L}$/u.test(first) ? [first + second, ...rest] : [first, second, ...rest];
	}).filter((part) => part.length > 1 || /\p{N}/u.test(part));
}

// Every word of the text in order, repeats included, in lower case: each name whole and, when it is made of several
// words, its parts too. The index side: what a store indexes.
export function searchTokens(text: unknown): string[] {
	return [...String(text ?? "").matchAll(/[\p{L}\p{M}\p{N}_]+/gu)].flatMap(([word]) => {
		const parts = wordParts(word);
		return (parts.length > 1 || (parts.length === 1 && parts[0] !== word) ? [word, ...parts] : [word]).map((item) => item.toLowerCase());
	});
}

// The query side: the distinct words of the text without common English words. A text of only common words ("who is
// it") keeps them all.
export function searchWords(text: unknown): string[] {
	const words = [...new Set(searchTokens(text))];
	const telling = words.filter((word) => !COMMON_WORDS.has(word) && !/^(?:[a-z]|_+)$/.test(word));
	return telling.length > 0 ? telling : words;
}

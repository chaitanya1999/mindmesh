// word-extractor ships no type declarations; this covers the one call server.ts makes.
declare module "word-extractor" {
	export default class WordExtractor {
		extract(source: string | Buffer): Promise<{ getBody(): string }>;
	}
}

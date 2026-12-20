// @ts-nocheck
import { importOptional } from "../../shared/modules.ts";

// Loads only the configured embedding provider; the Gemini one needs @google/genai.
export async function createEmbeddingProvider(config) {
	const provider = config.embedding.provider;

	if (provider === "gemini") {
		const { GeminiEmbeddingProvider } = await importOptional(() => import("./geminiEmbeddingProvider.ts"), { packageName: "@google/genai", usedFor: "The Gemini embedding provider" });
		return new GeminiEmbeddingProvider(config.embedding.gemini);
	}

	if (provider === "hub") {
		const { HubEmbeddingProvider } = await import("./hubEmbeddingProvider.ts");
		return new HubEmbeddingProvider(config.embedding.hub);
	}

	// Chroma embeds the text itself (its default embedding function, package @chroma-core/default-embed).
	if (provider === "chroma") {
		return null;
	}

	throw new Error(`Unsupported embedding provider: ${provider}`);
}

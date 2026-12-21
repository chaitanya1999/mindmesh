import type { MindMeshConfig } from "../../core/contracts/config.ts";
import type { EmbeddingProvider } from "../../core/contracts/providers.ts";
import { importOptional } from "../../shared/modules.ts";

// Loads only the configured embedding provider; the Gemini one needs @google/genai.
// Returns null for "chroma": Chroma embeds the text itself (its default embedding function, package
// @chroma-core/default-embed).
export async function createEmbeddingProvider(config: MindMeshConfig): Promise<EmbeddingProvider | null> {
	const provider = config.embedding.provider;

	if (provider === "gemini") {
		const { GeminiEmbeddingProvider } = await importOptional(() => import("./geminiEmbeddingProvider.ts"), { packageName: "@google/genai", usedFor: "The Gemini embedding provider" });
		return new GeminiEmbeddingProvider(config.embedding.gemini ?? {});
	}

	if (provider === "hub") {
		const { HubEmbeddingProvider } = await import("./hubEmbeddingProvider.ts");
		return new HubEmbeddingProvider(config.embedding.hub ?? {});
	}

	if (provider === "chroma") {
		return null;
	}

	throw new Error(`Unsupported embedding provider: ${provider}`);
}

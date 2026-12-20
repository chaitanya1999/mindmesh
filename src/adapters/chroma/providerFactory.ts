// @ts-nocheck
import { importOptional } from "../../shared/modules.ts";
import { createEmbeddingProvider } from "../embedding/providerFactory.ts";

// Loads the Chroma store (and with it chromadb) only when Chroma is the configured vector provider.
export async function createVectorStore(config) {
	if (config.vector.provider === "chroma") {
		const { ChromaVectorStore } = await importOptional(() => import("./chromaVectorStore.ts"), { packageName: "chromadb", usedFor: "The Chroma vector store" });
		return new ChromaVectorStore(config.vector.chroma, {
			embeddingProvider: await createEmbeddingProvider(config),
		});
	}

	throw new Error(`Unsupported vector provider: ${config.vector.provider}`);
}

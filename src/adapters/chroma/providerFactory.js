import { importOptional } from "../../shared/modules.js";
import { createEmbeddingProvider } from "../embedding/providerFactory.js";

// Loads the Chroma store (and with it chromadb) only when Chroma is the configured vector provider.
export async function createVectorStore(config) {
	if (config.vector.provider === "chroma") {
		const { ChromaVectorStore } = await importOptional(() => import("./chromaVectorStore.js"), { packageName: "chromadb", usedFor: "The Chroma vector store" });
		return new ChromaVectorStore(config.vector.chroma, {
			embeddingProvider: await createEmbeddingProvider(config),
		});
	}

	throw new Error(`Unsupported vector provider: ${config.vector.provider}`);
}

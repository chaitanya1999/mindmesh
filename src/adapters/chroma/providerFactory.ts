import type { MindMeshConfig } from "../../core/contracts/config.ts";
import type { VectorStore } from "../../core/contracts/stores.ts";
import { importOptional } from "../../shared/modules.ts";
import { createEmbeddingProvider } from "../embedding/providerFactory.ts";

// Loads the Chroma store (and with it chromadb) only when Chroma is the configured vector provider.
export async function createVectorStore(config: MindMeshConfig): Promise<VectorStore> {
	if (config.vector.provider === "chroma" && config.vector.chroma) {
		const { ChromaVectorStore } = await importOptional(() => import("./chromaVectorStore.ts"), { packageName: "chromadb", usedFor: "The Chroma vector store" });
		return new ChromaVectorStore(config.vector.chroma, {
			embeddingProvider: await createEmbeddingProvider(config),
		});
	}

	throw new Error(config.vector.provider === "chroma" ? "Missing vector.chroma settings in config.json." : `Unsupported vector provider: ${config.vector.provider}`);
}

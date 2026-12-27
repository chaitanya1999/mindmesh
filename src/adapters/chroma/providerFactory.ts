import type { MindMeshConfig } from "../../core/contracts/config.ts";
import type { VectorStore } from "../../core/contracts/stores.ts";
import type { ChromaVectorStore } from "./chromaVectorStore.ts";
import { importOptional } from "../../shared/modules.ts";
import { createEmbeddingProvider } from "../embedding/providerFactory.ts";
import { NoVectorStore } from "./noVectorStore.ts";

// Loads the Chroma store (and with it chromadb) only when Chroma is the configured vector provider. With the search by
// meaning switched off, neither the vector database nor the embedding model is loaded, and their settings are not read.
export async function createVectorStore(config: MindMeshConfig): Promise<VectorStore> {
	if (config.search?.vector === false) {
		return new NoVectorStore();
	}
	if (config.vector.provider === "chroma" && config.vector.chroma) {
		const { ChromaVectorStore } = await importOptional(() => import("./chromaVectorStore.ts"), { packageName: "chromadb", usedFor: "The Chroma vector store" });
		return new ChromaVectorStore(config.vector.chroma, {
			embeddingProvider: await createEmbeddingProvider(config),
		});
	}

	throw new Error(config.vector.provider === "chroma" ? "Missing vector.chroma settings in config.json." : `Unsupported vector provider: ${config.vector.provider}`);
}

// The Chroma store alone, for `npm run kg:clear-chroma`: it reads only vector.chroma (no embedding model, schema
// or graph store), so the recovery command works when those settings are broken. Deleting needs no embeddings.
export async function createChromaMaintenanceStore(config: MindMeshConfig): Promise<ChromaVectorStore> {
	if (!config.vector.chroma) {
		throw new Error("Missing vector.chroma settings in config.json.");
	}
	const { ChromaVectorStore } = await importOptional(() => import("./chromaVectorStore.ts"), { packageName: "chromadb", usedFor: "The Chroma vector store" });
	return new ChromaVectorStore(config.vector.chroma);
}

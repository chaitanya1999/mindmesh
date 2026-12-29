// Compile-time only (checked by `npm run typecheck`, never run): every adapter and the in-memory test store must
// fit its contract in src/core/contracts, signatures included. The classes also declare `implements`; this file
// keeps the check if one of them drops it. A mismatch is a type error here that names the class.
import type { GraphStore, VectorStore } from "../src/core/contracts/stores.ts";
import type { EmbeddingProvider, LlmProvider } from "../src/core/contracts/providers.ts";
import type { Neo4jGraphStore } from "../src/adapters/neo4j/neo4jGraphStore.ts";
import type { SqliteGraphStore } from "../src/adapters/sqlite/sqliteGraphStore.ts";
import type { ChromaVectorStore } from "../src/adapters/chroma/chromaVectorStore.ts";
import type { GeminiProvider } from "../src/adapters/llm/geminiProvider.ts";
import type { OllamaProvider } from "../src/adapters/llm/ollamaProvider.ts";
import type { CustomHttpProvider } from "../src/adapters/llm/customHttpProvider.ts";
import type { HubChatProvider } from "../src/adapters/llm/hubChatProvider.ts";
import type { GeminiEmbeddingProvider } from "../src/adapters/embedding/geminiEmbeddingProvider.ts";
import type { HubEmbeddingProvider } from "../src/adapters/embedding/hubEmbeddingProvider.ts";
import type { MemoryGraphStore } from "./helpers/memoryStores.ts";

// A type error when Implementation does not fit Contract (a missing method or a mismatched signature).
type Fits<Contract, Implementation extends Contract> = [Contract, Implementation];

export type GraphStores = [Fits<GraphStore, Neo4jGraphStore>, Fits<GraphStore, SqliteGraphStore>, Fits<GraphStore, MemoryGraphStore>];
export type VectorStores = [Fits<VectorStore, ChromaVectorStore>];
export type LlmProviders = [
	Fits<LlmProvider, GeminiProvider>,
	Fits<LlmProvider, OllamaProvider>,
	Fits<LlmProvider, CustomHttpProvider>,
	Fits<LlmProvider, HubChatProvider>,
];
export type EmbeddingProviders = [Fits<EmbeddingProvider, GeminiEmbeddingProvider>, Fits<EmbeddingProvider, HubEmbeddingProvider>];

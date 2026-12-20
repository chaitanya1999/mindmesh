// Compile-time only (checked by `npm run typecheck`, never run): every adapter and the in-memory test stores must
// have every method of the contracts in src/core/contracts; a missing method is a type error here. While the
// adapters are still JavaScript only the method names are compared (types inferred from untyped JavaScript are too
// loose to compare signatures); converted adapters declare `implements` and get full signature checks.
import type { GraphStore, SearchStore, ProposalStore } from "../src/core/contracts/stores.ts";
import type { EmbeddingProvider, LlmProvider } from "../src/core/contracts/providers.ts";
import type { Neo4jGraphStore } from "../src/adapters/neo4j/neo4jGraphStore.js";
import type { ChromaVectorStore } from "../src/adapters/chroma/chromaVectorStore.js";
import type { GeminiProvider } from "../src/adapters/llm/geminiProvider.ts";
import type { OllamaProvider } from "../src/adapters/llm/ollamaProvider.ts";
import type { CustomHttpProvider } from "../src/adapters/llm/customHttpProvider.ts";
import type { HubChatProvider } from "../src/adapters/llm/hubChatProvider.ts";
import type { GeminiEmbeddingProvider } from "../src/adapters/embedding/geminiEmbeddingProvider.ts";
import type { HubEmbeddingProvider } from "../src/adapters/embedding/hubEmbeddingProvider.ts";
import type { MemoryGraphStore } from "./helpers/memoryStores.js";

// The contract's required methods (optional ones, such as LlmProvider.verifyConnectivity, may be absent).
type RequiredKeys<T> = { [K in keyof T]-?: {} extends Pick<T, K> ? never : K }[keyof T];
// never when Implementation has every required method of Contract; otherwise the names of the missing methods.
type Missing<Contract, Implementation> = Exclude<RequiredKeys<Contract>, keyof Implementation>;
// A type error names the missing methods.
type Fits<Contract, Implementation, Gap extends never> = [Contract, Implementation, Gap];

export type GraphStores = [
	Fits<GraphStore, Neo4jGraphStore, Missing<GraphStore, Neo4jGraphStore>>,
	Fits<GraphStore, MemoryGraphStore, Missing<GraphStore, MemoryGraphStore>>,
];
export type VectorStores = [
	Fits<SearchStore, ChromaVectorStore, Missing<SearchStore, ChromaVectorStore>>,
	Fits<ProposalStore, ChromaVectorStore, Missing<ProposalStore, ChromaVectorStore>>,
];
export type LlmProviders = [
	Fits<LlmProvider, GeminiProvider, Missing<LlmProvider, GeminiProvider>>,
	Fits<LlmProvider, OllamaProvider, Missing<LlmProvider, OllamaProvider>>,
	Fits<LlmProvider, CustomHttpProvider, Missing<LlmProvider, CustomHttpProvider>>,
	Fits<LlmProvider, HubChatProvider, Missing<LlmProvider, HubChatProvider>>,
];
export type EmbeddingProviders = [
	Fits<EmbeddingProvider, GeminiEmbeddingProvider, Missing<EmbeddingProvider, GeminiEmbeddingProvider>>,
	Fits<EmbeddingProvider, HubEmbeddingProvider, Missing<EmbeddingProvider, HubEmbeddingProvider>>,
];

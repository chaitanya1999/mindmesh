// The shape of config.json after its placeholders are resolved (src/core/config.ts). README "Configuration"
// describes each setting; config.example.json shows every key. Provider sections are optional: only the
// configured provider's section is read.

import type { ScopeSettings } from "./scope.ts";

export interface GeminiLlmConfig {
	apiKey?: string;
	model?: string;
}

export interface OllamaConfig {
	baseUrl?: string;
	model?: string;
	think?: boolean | string | null;
	temperature?: number | string | null;
}

// A relay ("bridge") that forwards the request to the real endpoint; one entry per sub-provider.
export interface CustomSubProviderConfig {
	endpoint?: string;
	bridgedEndpoint?: string;
	apiKey?: string;
	model?: string;
}

export interface CustomLlmConfig {
	subProvider: string;
	[subProvider: string]: CustomSubProviderConfig | string | undefined;
}

export interface HubLlmConfig {
	baseUrl?: string;
	apiKey?: string;
	model?: string;
	temperature?: number | string | null;
}

export interface LlmConfig {
	provider: string;
	gemini?: GeminiLlmConfig;
	ollama?: OllamaConfig;
	custom?: CustomLlmConfig;
	hub?: HubLlmConfig;
}

export interface Neo4jConfig {
	instance?: string;
	uri: string;
	database?: string;
	username: string;
	password: string;
}

export interface ChromaConfig {
	path: string;
	tenant?: string;
	database?: string;
	nodeCollection: string;
	relationCollection: string;
	// The proposal index; default kg_proposals.
	proposalCollection?: string;
}

export interface GeminiEmbeddingConfig {
	apiKey?: string;
	model?: string;
	outputDimensionality?: number | string;
}

export interface HubEmbeddingConfig {
	baseUrl?: string;
	apiKey?: string;
	model?: string;
	encodingFormat?: string;
	dimensions?: number | string;
	batchSize?: number | string;
}

export interface EmbeddingConfig {
	provider: string;
	gemini?: GeminiEmbeddingConfig;
	hub?: HubEmbeddingConfig;
	chroma?: Record<string, never>;
}

export interface RagConfig {
	// Nodes kept, and pending proposals kept, by Ask.
	topK?: number;
	proposalTopK?: number;
	depth?: number;
	memory?: { enabled?: boolean; maxMessages?: number; maxMessageChars?: number };
}

export interface IngestionConfig {
	mode?: "auto" | "hitl" | string;
	hitlDefaultUserName?: string;
	contextEnabled?: boolean;
	// Nodes kept; pending proposals kept by search; newest pending proposals added whatever their topic.
	contextTopK?: number;
	contextProposalTopK?: number;
	contextRecentProposals?: number;
	contextDepth?: number;
}

// Which searches run, and how their results are merged (src/core/search/searchSettings.ts has the defaults).
export interface SearchConfig {
	// The search by words (BM25), and the search by meaning (vectors). Not both false.
	bm25?: boolean;
	vector?: boolean;
	candidates?: number;
	bm25Share?: number;
	rrfK?: number;
	nameWeight?: number;
}

export interface LoggingConfig {
	enabled?: boolean;
	directory?: string;
	scopes?: string[];
}

export interface PromptsConfig {
	extractionCustomSystemPath?: string;
	answerSystemPath?: string;
	contextFormatPath?: string;
	jobScannerSystemPath?: string;
	jobNuggetSystemPath?: string;
}

// The app data store (proposals; later users and spaces). `path` is relative to the repository root, ":memory:" for tests.
export interface AppDataConfig {
	provider: string;
	sqlite?: { path?: string };
}

export interface MindMeshConfig {
	llm: LlmConfig;
	// provider "neo4j" or "sqlite". The SQLite `path` is relative to the repository root, a file of its own.
	graph: { provider: string; neo4j?: Neo4jConfig; sqlite?: { path?: string } };
	vector: { provider: string; chroma?: ChromaConfig };
	appData: AppDataConfig;
	embedding: EmbeddingConfig;
	rag?: RagConfig;
	ingestion?: IngestionConfig;
	search?: SearchConfig;
	schema?: { path?: string };
	scope?: Partial<ScopeSettings>;
	logging?: LoggingConfig;
	prompts?: PromptsConfig;
	mcp?: { allowReviewDecisions?: boolean; userName?: string };
	admin?: { passwordHash?: string; sessionMinutes?: number };
}

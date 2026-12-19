// What core expects from the model providers (src/adapters/llm, src/adapters/embedding).

import type { GraphPayload } from "./records.ts";

// The debug log a request may write to (core/logging/debugLogger.js).
export interface DebugLogger {
	section(title: string, body: unknown): void;
	[key: string]: unknown;
}

export interface TextRequest {
	systemPrompt: string;
	prompt: string;
	debugLogger?: DebugLogger | null;
}

export interface ExtractionRequest {
	text: string;
	systemPrompt: string;
	prompt?: string;
	debugLogger?: DebugLogger | null;
}

export interface AnswerRequest {
	systemPrompt: string;
	context?: string;
	query?: string;
	prompt?: string;
	debugLogger?: DebugLogger | null;
}

export interface LlmProvider {
	generateText(request: TextRequest): Promise<string>;
	extractGraphWithRawResponse(request: ExtractionRequest): Promise<{ graph: Partial<GraphPayload>; rawResponse: string }>;
	extractGraph(request: ExtractionRequest): Promise<Partial<GraphPayload>>;
	generateAnswer(request: AnswerRequest): Promise<string>;
	verifyConnectivity?(): Promise<unknown>;
}

export interface EmbeddingProvider {
	embedDocuments(texts: string[]): Promise<number[][]>;
	embedQuery(text: string): Promise<number[]>;
}

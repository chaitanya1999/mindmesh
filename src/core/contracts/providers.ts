// What core expects from the model providers (src/adapters/llm, src/adapters/embedding).

// The debug log a request may write to (core/logging/debugLogger.ts).
export interface DebugLogger {
	section(title: string, body: unknown): void;
	[key: string]: unknown;
}

export interface TextRequest {
	systemPrompt: string;
	prompt: string;
	debugLogger?: DebugLogger | null;
}

// An LLM adapter sends text and returns the model's text; core builds the requests and reads the extraction
// records out of the response (src/core/llm/llmRequests.ts).
export interface LlmProvider {
	generateText(request: TextRequest): Promise<string>;
	verifyConnectivity?(): Promise<unknown>;
}

export interface EmbeddingProvider {
	embedDocuments(texts: string[]): Promise<number[][]>;
	embedQuery(text: string): Promise<number[]>;
}

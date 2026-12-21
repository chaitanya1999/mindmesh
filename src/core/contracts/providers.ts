// What core expects from the model providers (src/adapters/llm, src/adapters/embedding).

// The debug log a request may write to (core/logging/debugLogger.ts). A disabled logger accepts every call
// and writes nothing.
export interface DebugLogger {
	enabled: boolean;
	path: string | null;
	log(value: unknown): void;
	section(title: string, value: unknown): void;
	json(title: string, value: unknown): void;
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

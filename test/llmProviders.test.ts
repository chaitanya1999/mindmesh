// Message building and response reading of the LLM adapters (no network).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildHubMessages, extractHubChatContent } from "../src/adapters/llm/hubChatProvider.ts";
import { buildOllamaMessages, extractOllamaText, OllamaProvider } from "../src/adapters/llm/ollamaProvider.ts";
import { GeminiEmbeddingProvider } from "../src/adapters/embedding/geminiEmbeddingProvider.ts";
import type { GoogleGenAI } from "@google/genai";

describe("hub provider", () => {
	it("keeps system and user messages, and sends a single rendered prompt as a user message", () => {
		const hubMessages = buildHubMessages({ systemPrompt: "System instructions", prompt: "User request" });
		assert.ok(hubMessages[0].role === "system" && hubMessages[1].role === "user", "Hub provider should preserve system/user messages when both are present.");
		const hubSingleMessage = buildHubMessages({ systemPrompt: "Fully rendered extraction prompt", prompt: "" });
		assert.ok(hubSingleMessage.length === 1 && hubSingleMessage[0].role === "user", "Hub provider should send rendered single prompts as a user message.");
	});

	it("reads string and array chat content", () => {
		assert.equal(extractHubChatContent({ choices: [{ message: { content: "hello" } }] }), "hello", "Hub provider failed to extract string chat content.");
		assert.equal(extractHubChatContent({ choices: [{ message: { content: [{ type: "text", text: "hello" }] } }] }), "hello", "Hub provider failed to extract array chat content.");
	});
});

describe("Ollama provider", () => {
	it("builds chat messages and strips inline thinking markup", () => {
		const ollamaMessages = buildOllamaMessages({ systemPrompt: "System instructions", prompt: "User request" });
		assert.ok(ollamaMessages[0].role === "system" && ollamaMessages[1].role === "user", "Ollama provider should preserve system/user messages in chat mode.");
		assert.equal(extractOllamaText({ message: { content: "<think>hidden</think>hello" } }), "hello", "Ollama provider should strip inline thinking markup from chat content.");
		const ollamaChatProvider = new OllamaProvider({ baseUrl: "http://localhost:11434/", model: "mistral", think: false, temperature: 0 });
		assert.equal(ollamaChatProvider.buildRequestBody({ systemPrompt: "S", prompt: "P" }).messages?.length, 2, "Ollama chat mode should build messages.");
	});
});

describe("Gemini embedding provider", () => {
	it("sends at most 100 texts per request and returns the embeddings in order", async () => {
		const provider = new GeminiEmbeddingProvider({ apiKey: "test-key", model: "test-model" });
		const requestSizes: number[] = [];
		// Only models.embedContent is reached; each text's embedding is its own number.
		provider.ai = { models: { async embedContent({ contents }: { contents: string[] }) {
			requestSizes.push(contents.length);
			return { embeddings: contents.map((text) => ({ values: [Number(text)] })) };
		} } } as unknown as GoogleGenAI;

		const texts = Array.from({ length: 250 }, (_, index) => String(index));
		const embeddings = await provider.embedDocuments(texts);

		assert.deepEqual(requestSizes, [100, 100, 50]);
		assert.deepEqual(embeddings.map(([value]) => value), texts.map(Number));
		assert.deepEqual(await provider.embedDocuments([]), [], "no request for no texts");
		assert.deepEqual(requestSizes, [100, 100, 50]);
	});
});

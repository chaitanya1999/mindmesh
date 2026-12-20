import { GoogleGenAI } from "@google/genai";
import type { GeminiLlmConfig } from "../../core/contracts/config.ts";
import type { LlmProvider, TextRequest } from "../../core/contracts/providers.ts";

export class GeminiProvider implements LlmProvider {
	model: string;
	ai: GoogleGenAI;

	constructor({ apiKey, model }: GeminiLlmConfig) {
		if (!apiKey) {
			throw new Error("Missing Gemini API key. Set llm.gemini.apiKey in config.json.");
		}

		this.model = model ?? "";
		this.ai = new GoogleGenAI({ apiKey });
	}

	async generateText({ systemPrompt, prompt }: TextRequest): Promise<string> {
		const response = await this.ai.models.generateContent({
			model: this.model,
			contents: `${systemPrompt}\n\n${prompt}`,
		});

		// No text when the response was blocked or empty; callers expect a string.
		if (typeof response.text !== "string") {
			throw new Error("Gemini response contained no text (blocked or empty).");
		}
		return response.text;
	}
}

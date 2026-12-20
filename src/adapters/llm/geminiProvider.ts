// @ts-nocheck
import { GoogleGenAI } from "@google/genai";

export class GeminiProvider {
	constructor({ apiKey, model }) {
		if (!apiKey) {
			throw new Error("Missing Gemini API key. Set GEMINI_API_KEY, GOOGLE_API_KEY, or config.json apiKey.");
		}

		this.model = model;
		this.ai = new GoogleGenAI({ apiKey });
	}

	async generateText({ systemPrompt, prompt }) {
		const response = await this.ai.models.generateContent({
			model: this.model,
			contents: `${systemPrompt}\n\n${prompt}`,
		});

		return response.text;
	}
}

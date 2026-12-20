import { GoogleGenAI } from "@google/genai";
import type { GeminiEmbeddingConfig } from "../../core/contracts/config.ts";
import type { EmbeddingProvider } from "../../core/contracts/providers.ts";

function optionalPositiveNumber(value: unknown): number | undefined {
	const numberValue = Number(value);
	return Number.isFinite(numberValue) && numberValue > 0 ? numberValue : undefined;
}

export class GeminiEmbeddingProvider implements EmbeddingProvider {
	model: string;
	outputDimensionality: number | undefined;
	ai: GoogleGenAI;

	constructor({ apiKey, model, outputDimensionality }: GeminiEmbeddingConfig) {
		if (!apiKey) {
			throw new Error("Missing Gemini embedding API key. Set embedding.gemini.apiKey in config.json.");
		}

		this.model = model ?? "";
		this.outputDimensionality = optionalPositiveNumber(outputDimensionality);
		this.ai = new GoogleGenAI({ apiKey });
	}

	async embedTexts(texts: string[], taskType: string): Promise<number[][]> {
		if (texts.length === 0) {
			return [];
		}

		const config: { taskType: string; outputDimensionality?: number } = { taskType };
		if (this.outputDimensionality) {
			config.outputDimensionality = this.outputDimensionality;
		}

		const response = await this.ai.models.embedContent({
			model: this.model,
			contents: texts,
			config,
		});
		const embeddings = response.embeddings?.map((embedding) => embedding.values ?? []) ?? [];

		if (embeddings.length !== texts.length) {
			throw new Error(`Gemini embedding response count mismatch. Expected ${texts.length}, received ${embeddings.length}.`);
		}

		return embeddings;
	}

	async embedDocuments(texts: string[]): Promise<number[][]> {
		return this.embedTexts(texts, "RETRIEVAL_DOCUMENT");
	}

	async embedQuery(text: string): Promise<number[]> {
		const [embedding] = await this.embedTexts([text], "RETRIEVAL_QUERY");
		return embedding ?? [];
	}
}

import { GoogleGenAI } from "@google/genai";
import type { GeminiEmbeddingConfig } from "../../core/contracts/config.ts";
import type { EmbeddingProvider } from "../../core/contracts/providers.ts";

const GEMINI_BATCH_SIZE = 100;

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

	// One request per GEMINI_BATCH_SIZE texts: Gemini accepts at most 100 inputs per embedding request.
	async embedTexts(texts: string[], taskType: string): Promise<number[][]> {
		const config: { taskType: string; outputDimensionality?: number } = { taskType };
		if (this.outputDimensionality) {
			config.outputDimensionality = this.outputDimensionality;
		}

		const embeddings: number[][] = [];
		for (let start = 0; start < texts.length; start += GEMINI_BATCH_SIZE) {
			const batch = texts.slice(start, start + GEMINI_BATCH_SIZE);
			const response = await this.ai.models.embedContent({
				model: this.model,
				contents: batch,
				config,
			});
			const batchEmbeddings = response.embeddings?.map((embedding) => embedding.values ?? []) ?? [];
			if (batchEmbeddings.length !== batch.length) {
				throw new Error(`Gemini embedding response count mismatch. Expected ${batch.length}, received ${batchEmbeddings.length}.`);
			}
			embeddings.push(...batchEmbeddings);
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

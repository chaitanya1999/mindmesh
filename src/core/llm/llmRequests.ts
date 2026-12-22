// What core asks of the LLM. The adapters (src/adapters/llm) only send text and return text
// (LlmProvider.generateText()); building the request, logging the raw response and reading the extraction
// records out of it happen here, once for every provider.

import type { DebugLogger, LlmProvider } from "../contracts/providers.ts";
import { parseGraphExtraction } from "../ingestion/recordSyntax.ts";

export interface ExtractionResult {
	// The records parsed from the response, before normalization (normalizeGraphPayload()).
	graph: ReturnType<typeof parseGraphExtraction>;
	// The model's exact output; stored on the HITL proposal.
	rawResponse: string;
}

// `prompt` is the user turn; ingestion and regeneration pass "" because the whole request is in the system prompt.
export async function extractGraph(
	llmProvider: LlmProvider,
	{ text, systemPrompt, prompt, debugLogger }: { text: string; systemPrompt: string; prompt?: string; debugLogger?: DebugLogger | null },
): Promise<ExtractionResult> {
	const rawResponse = await llmProvider.generateText({
		systemPrompt,
		prompt: prompt ?? `Extract graph data from this text:\n\n${text}`,
		debugLogger,
	});
	debugLogger?.section("Raw LLM Extraction Response", rawResponse);
	return { graph: parseGraphExtraction(rawResponse), rawResponse };
}

// Ask answers and job reports. `prompt` is the rendered prompt; without it a plain context/question prompt is used.
export async function generateAnswer(
	llmProvider: LlmProvider,
	{ systemPrompt, context, query, prompt, debugLogger }: { systemPrompt: string; context?: string; query?: string; prompt?: string; debugLogger?: DebugLogger | null },
): Promise<string> {
	const answer = await llmProvider.generateText({
		systemPrompt,
		prompt: prompt ?? `Graph context:\n${context}\n\nQuestion: ${query}\n\nAnswer:`,
	});
	debugLogger?.section("Raw LLM Answer Response", answer);
	return answer;
}

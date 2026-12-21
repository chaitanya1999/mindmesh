import type { MindMeshConfig } from "../../core/contracts/config.ts";
import type { LlmProvider } from "../../core/contracts/providers.ts";
import { importOptional } from "../../shared/modules.ts";

// Loads only the configured LLM provider; the Gemini one needs @google/genai, the others use fetch.
export async function createLlmProvider(config: MindMeshConfig, overrideProvider?: string): Promise<LlmProvider> {
	const provider = overrideProvider || config.llm.provider;

	if (provider === "gemini") {
		const { GeminiProvider } = await importOptional(() => import("./geminiProvider.ts"), { packageName: "@google/genai", usedFor: "The Gemini LLM provider" });
		return new GeminiProvider(config.llm.gemini ?? {});
	}

	if (provider === "ollama") {
		const { OllamaProvider } = await import("./ollamaProvider.ts");
		return new OllamaProvider(config.llm.ollama ?? {});
	}

	if (provider === "custom") {
		const { CustomHttpProvider } = await import("./customHttpProvider.ts");
		return new CustomHttpProvider(config.llm.custom ?? { subProvider: "" });
	}

	if (provider === "hub") {
		const { HubChatProvider } = await import("./hubChatProvider.ts");
		return new HubChatProvider(config.llm.hub ?? {});
	}

	throw new Error(`Unsupported LLM provider: ${provider}`);
}

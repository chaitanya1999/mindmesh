import { importOptional } from "../../shared/modules.js";

// Loads only the configured LLM provider; the Gemini one needs @google/genai, the others use fetch.
export async function createLlmProvider(config, overrideProvider) {
	const provider = overrideProvider || config.llm.provider;

	if (provider === "gemini") {
		const { GeminiProvider } = await importOptional(() => import("./geminiProvider.js"), { packageName: "@google/genai", usedFor: "The Gemini LLM provider" });
		return new GeminiProvider(config.llm.gemini);
	}

	if (provider === "ollama") {
		const { OllamaProvider } = await import("./ollamaProvider.js");
		return new OllamaProvider(config.llm.ollama);
	}

	if (provider === "custom") {
		const { CustomHttpProvider } = await import("./customHttpProvider.js");
		return new CustomHttpProvider(config.llm.custom);
	}

	if (provider === "hub") {
		const { HubChatProvider } = await import("./hubChatProvider.js");
		return new HubChatProvider(config.llm.hub);
	}

	throw new Error(`Unsupported LLM provider: ${provider}`);
}

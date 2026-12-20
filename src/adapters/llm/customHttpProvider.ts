import type { CustomLlmConfig, CustomSubProviderConfig } from "../../core/contracts/config.ts";
import type { LlmProvider, TextRequest } from "../../core/contracts/providers.ts";

interface GeminiResponse {
	candidates?: { content?: { parts?: { text?: unknown; thought?: unknown }[] } }[];
}

interface OpenAiResponse {
	choices?: { message?: { content?: unknown } }[];
}

function buildPrompt({ systemPrompt, prompt }: Partial<TextRequest>): string {
	return [systemPrompt, prompt].filter(Boolean).join("\n\n");
}

// Sends the request to a relay ("bridge") endpoint, which forwards it to the sub-provider's real endpoint.
export class CustomHttpProvider implements LlmProvider {
	customConfig: CustomLlmConfig;
	subProvider: string;
	subProviderConfig: CustomSubProviderConfig;

	constructor(customConfig: CustomLlmConfig) {
		const { subProvider } = customConfig;
		this.customConfig = customConfig;
		this.subProvider = subProvider;
		const subProviderConfig = customConfig[subProvider];
		this.subProviderConfig = typeof subProviderConfig === "object" ? subProviderConfig : {};

		if (!this.subProviderConfig.endpoint) {
			throw new Error(`Missing custom LLM endpoint. Set llm.custom.${subProvider}.endpoint in config.json.`);
		}
	}

	generateFetchRequest(systemPrompt: string, prompt: string): Promise<Response> {
		const spConfig = this.subProviderConfig;
		const requestObj: RequestInit = {
			method: "POST",
			headers: {
				"accept": "text/plain, */*",
				"content-type": "application/json",
			},
		};

		if (this.subProvider === "gemini") {
			const text = buildPrompt({ systemPrompt, prompt });
			requestObj.body = JSON.stringify({
				endpoint: spConfig.bridgedEndpoint,
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"X-goog-api-key": spConfig.apiKey,
				},
				body: {
					contents: [{ parts: [{ text }] }],
				},
			});
		} else if (this.subProvider === "openai") {
			requestObj.body = JSON.stringify({
				endpoint: spConfig.bridgedEndpoint,
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"Authorization": `Bearer ${spConfig.apiKey}`,
				},
				body: {
					model: spConfig.model,
					messages: [
						{ role: "system", content: systemPrompt },
						{ role: "user", content: prompt },
					],
				},
			});
		}

		return fetch(spConfig.endpoint ?? "", requestObj);
	}

	async generateText({ systemPrompt, prompt }: TextRequest): Promise<string> {
		const response = await this.generateFetchRequest(systemPrompt, prompt);

		const responseJson: unknown = await response.json();
		const responseText = JSON.stringify(responseJson);

		if (!response.ok) {
			throw new Error(`Custom LLM request failed: ${response.status} ${response.statusText}${responseText ? ` - ${responseText}` : ""}`);
		}

		return this.extractCustomHttpText(responseJson);
	}

	extractCustomHttpText(response: unknown): string {
		if (typeof response === "string") {
			return response;
		}

		let llmText: unknown = "";
		if (this.subProvider === "gemini") {
			llmText = (response as GeminiResponse | null)?.candidates?.[0]?.content?.parts?.find((part) => !part.thought)?.text;
		} else if (this.subProvider === "openai") {
			llmText = (response as OpenAiResponse | null)?.choices?.[0]?.message?.content;
		}

		if (typeof llmText === "string") {
			return llmText;
		}

		throw new Error("Custom LLM response did not contain a non-thought text part.");
	}
}

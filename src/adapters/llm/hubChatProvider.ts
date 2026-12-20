import type { HubLlmConfig } from "../../core/contracts/config.ts";
import type { LlmProvider, TextRequest } from "../../core/contracts/providers.ts";

export interface ChatMessage {
	role: "system" | "user";
	content: string;
}

interface HubRequestBody {
	model: string;
	messages: ChatMessage[];
	temperature?: number;
}

function trimTrailingSlash(value: unknown): string {
	return String(value ?? "").replace(/\/$/, "");
}

export function buildHubMessages({ systemPrompt, prompt }: Partial<TextRequest>): ChatMessage[] {
	const systemText = String(systemPrompt ?? "").trim();
	const userText = String(prompt ?? "").trim();

	if (systemText && userText) {
		return [
			{ role: "system", content: systemText },
			{ role: "user", content: userText },
		];
	}

	if (systemText) {
		return [{ role: "user", content: systemText }];
	}

	if (userText) {
		return [{ role: "user", content: userText }];
	}

	throw new Error("Hub LLM request requires a systemPrompt or prompt.");
}

export function extractHubChatContent(body: unknown): string {
	const content = (body as { choices?: { message?: { content?: unknown } }[] } | null)?.choices?.[0]?.message?.content;

	if (typeof content === "string") {
		return content;
	}

	if (Array.isArray(content)) {
		const text = content
			.map((part: unknown) => {
				if (typeof part === "string") {
					return part;
				}

				const { type, text } = (part ?? {}) as { type?: unknown; text?: unknown };
				if (type === "text" && typeof text === "string") {
					return text;
				}

				if (typeof text === "string") {
					return text;
				}

				return "";
			})
			.join("")
			.trim();

		if (text) {
			return text;
		}
	}

	throw new Error("Hub LLM response did not contain choices[0].message.content.");
}

export class HubChatProvider implements LlmProvider {
	baseUrl: string;
	apiKey: string;
	model: string;
	temperature: HubLlmConfig["temperature"];

	constructor({ baseUrl, apiKey, model, temperature = null }: HubLlmConfig) {
		if (!baseUrl) {
			throw new Error("Missing Hub LLM base URL. Set llm.hub.baseUrl in config.json.");
		}

		if (!apiKey) {
			throw new Error("Missing Hub LLM API key. Set llm.hub.apiKey in config.json.");
		}

		if (!model) {
			throw new Error("Missing Hub LLM model. Set llm.hub.model in config.json.");
		}

		this.baseUrl = trimTrailingSlash(baseUrl);
		this.apiKey = apiKey;
		this.model = model;
		this.temperature = temperature;
	}

	async generateText({ systemPrompt, prompt, debugLogger }: TextRequest): Promise<string> {
		const body: HubRequestBody = {
			model: this.model,
			messages: buildHubMessages({ systemPrompt, prompt }),
		};

		if (this.temperature !== null && this.temperature !== undefined && this.temperature !== "") {
			body.temperature = Number(this.temperature);
		}

		const response = await fetch(`${this.baseUrl}/v1/chat/completions`, {
			method: "POST",
			headers: {
				"accept": "application/json",
				"authorization": `Bearer ${this.apiKey}`,
				"content-type": "application/json",
			},
			body: JSON.stringify(body),
		});
		const responseText = await response.text();
		let responseBody: unknown = null;

		debugLogger?.section("Raw LLM Response", `STATUS - ${response.status}\nBODY - ${responseText}`);

		try {
			responseBody = responseText ? JSON.parse(responseText) : {};
		} catch {
			if (!response.ok) {
				throw new Error(`Hub LLM request failed: ${response.status} ${response.statusText}${responseText ? ` - ${responseText}` : ""}`);
			}

			throw new Error("Hub LLM response was not valid JSON.");
		}

		if (!response.ok) {
			throw new Error(`Hub LLM request failed: ${response.status} ${response.statusText}${responseText ? ` - ${responseText}` : ""}`);
		}

		return extractHubChatContent(responseBody);
	}

	async verifyConnectivity(): Promise<string> {
		const response = await fetch(`${this.baseUrl}/health?model=${encodeURIComponent(this.model)}`, {
			headers: {
				"accept": "application/json",
				"authorization": `Bearer ${this.apiKey}`,
			},
		});
		const responseText = await response.text();

		if (!response.ok) {
			throw new Error(`Hub LLM health check failed: ${response.status} ${response.statusText}${responseText ? ` - ${responseText}` : ""}`);
		}

		return responseText;
	}
}

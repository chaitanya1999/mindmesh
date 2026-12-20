import type { OllamaConfig } from "../../core/contracts/config.ts";
import type { LlmProvider, TextRequest } from "../../core/contracts/providers.ts";

export interface ChatMessage {
	role: "system" | "user";
	content: string;
}

interface OllamaRequestBody {
	model: string;
	stream: false;
	think?: boolean | string;
	options?: { temperature: number };
	messages?: ChatMessage[];
}

function trimTrailingSlash(value: unknown): string {
	return String(value ?? "").replace(/\/$/, "");
}

export function buildOllamaMessages({ systemPrompt, prompt }: Partial<TextRequest>): ChatMessage[] {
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

	throw new Error("Ollama request requires a systemPrompt or prompt.");
}

function normalizeThink(value: OllamaConfig["think"]): boolean | string | undefined {
	if (value === undefined || value === null || value === "") {
		return undefined;
	}

	if (typeof value === "boolean") {
		return value;
	}

	const text = String(value).trim().toLowerCase();
	if (text === "true") {
		return true;
	}

	if (text === "false") {
		return false;
	}

	return String(value).trim();
}

function stripThinkingMarkup(text: unknown): string {
	return String(text ?? "")
		.replace(/<think>[\s\S]*?<\/think>/gi, "")
		.replace(/<thinking>[\s\S]*?<\/thinking>/gi, "")
		.trim();
}

export function extractOllamaText(body: unknown): string {
	const content = (body as { message?: { content?: unknown } } | null)?.message?.content;
	if (typeof content === "string") {
		return stripThinkingMarkup(content);
	}

	throw new Error("Ollama chat response did not contain message.content.");
}

export class OllamaProvider implements LlmProvider {
	baseUrl: string;
	model: string;
	think: boolean | string | undefined;
	temperature: OllamaConfig["temperature"];

	constructor({ baseUrl, model, think = false, temperature = null }: OllamaConfig) {
		if (!baseUrl) {
			throw new Error("Missing Ollama base URL. Set llm.ollama.baseUrl in config.json.");
		}

		if (!model) {
			throw new Error("Missing Ollama model. Set llm.ollama.model in config.json.");
		}

		this.baseUrl = trimTrailingSlash(baseUrl);
		this.model = model;
		this.think = normalizeThink(think);
		this.temperature = temperature;
	}

	buildRequestBody({ systemPrompt, prompt }: Partial<TextRequest>): OllamaRequestBody {
		const body: OllamaRequestBody = {
			model: this.model,
			stream: false,
		};

		if (this.think !== undefined) {
			body.think = this.think;
		}

		if (this.temperature !== null && this.temperature !== undefined && this.temperature !== "") {
			body.options = {
				temperature: Number(this.temperature),
			};
		}

		body.messages = buildOllamaMessages({ systemPrompt, prompt });
		return body;
	}

	async generateText({ systemPrompt, prompt }: TextRequest): Promise<string> {
		const response = await fetch(`${this.baseUrl}/api/chat`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(this.buildRequestBody({ systemPrompt, prompt })),
		});
		const responseText = await response.text();

		if (!response.ok) {
			throw new Error(`Ollama request failed: ${response.status} ${response.statusText}${responseText ? ` - ${responseText}` : ""}`);
		}

		let body: unknown = null;
		try {
			body = responseText ? JSON.parse(responseText) : {};
		} catch {
			throw new Error("Ollama response was not valid JSON.");
		}

		return extractOllamaText(body);
	}

	async verifyConnectivity(): Promise<string> {
		const response = await fetch(`${this.baseUrl}/api/tags`, {
			headers: { "accept": "application/json" },
		});
		const responseText = await response.text();

		if (!response.ok) {
			throw new Error(`Ollama health check failed: ${response.status} ${response.statusText}${responseText ? ` - ${responseText}` : ""}`);
		}

		return responseText;
	}
}

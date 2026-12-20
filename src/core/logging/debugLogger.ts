import fs from "node:fs";
import path from "node:path";
import type { LoggingConfig } from "../contracts/config.ts";
import type { DebugLogger } from "../contracts/providers.ts";

export type { DebugLogger };

function timestampForFile(date = new Date()) {
	return date.toISOString().replace(/[:.]/g, "-");
}

function asText(value: unknown): string {
	if (typeof value === "string") {
		return value;
	}

	return JSON.stringify(value, null, 2);
}

function scopeEnabled(scopes: string[], name: string): boolean {
	return scopes.length === 0 || scopes.includes(name) || scopes.includes("*");
}

// Prints a pipeline step to the console and, when enabled, to the debug log.
export function logStep(debugLogger: DebugLogger | null | undefined, message: string): void {
	console.log(message);
	debugLogger?.log(message);
}

// Plain-object form of an error (including its cause chain) for debug logs.
export function errorDetails(error: unknown): Record<string, unknown> {
	if (error instanceof Error) {
		const { status, code } = error as Error & { status?: unknown; code?: unknown };
		return {
			name: error.name,
			message: error.message,
			stack: error.stack,
			status,
			code,
			cause: error.cause ? errorDetails(error.cause) : undefined,
		};
	}

	return {
		name: typeof error,
		message: String(error),
		value: error,
	};
}

// `name` sets the log file prefix; `scope` (defaults to name) is matched against `logging.scopes`.
export function createDebugLogger({ enabled = false, directory = "./logs", scopes = [], name = "debug", scope = name }: LoggingConfig & { name?: string; scope?: string } = {}): DebugLogger {
	if (!enabled || !scopeEnabled(scopes, scope)) {
		return {
			enabled: false,
			path: null,
			log() {},
			section() {},
			json() {},
		};
	}

	fs.mkdirSync(directory, { recursive: true });
	const filePath = path.join(directory, `${name}-${timestampForFile()}.log`);

	function append(content: string) {
		fs.appendFileSync(filePath, content, "utf8");
	}

	append([
		`# MindMesh ${name} Debug Log`,
		`createdAt: ${new Date().toISOString()}`,
		"",
	].join("\n"));

	return {
		enabled: true,
		path: filePath,
		log(value: unknown) {
			append(`${asText(value)}\n`);
		},
		section(title: string, value: unknown) {
			append([
				"",
				`## ${title}`,
				"",
				asText(value),
				"",
			].join("\n"));
		},
		json(title: string, value: unknown) {
			this.section(title, JSON.stringify(value, null, 2));
		},
	};
}

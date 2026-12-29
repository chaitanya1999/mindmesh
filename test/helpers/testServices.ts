// Builds MindMesh with in-memory stores (graph and proposals in SQLite :memory:), a scripted LLM, and a temp schema file, and starts the web app on a
// random port. One set of services per test file; call reset() in beforeEach.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import type { Express } from "express";
import type { MindMeshConfig, SearchConfig } from "../../src/core/contracts/config.ts";
import type { GraphNode, GraphRelation } from "../../src/core/contracts/records.ts";
import type { GraphSchemaFile, SchemaTypeEntry } from "../../src/core/schema/graphSchema.ts";
import type { TextRequest } from "../../src/core/contracts/providers.ts";
import { hashPassword } from "../../src/core/admin/adminAuth.ts";
import { createMindMesh } from "../../src/bootstrap/createMindMesh.ts";
import { SqliteAppDataStore } from "../../src/adapters/sqlite/sqliteAppDataStore.ts";
import { MemoryGraphStore, createMemoryVectorStore } from "./memoryStores.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const prompt = (name: string): string => path.join(ROOT, "prompts", name);

// The repository's prompt files, so no test depends on the local config.json.
export const TEST_PROMPT_PATHS = {
	extractionCustomSystemPath: prompt("extraction-system-custom.md"),
	answerSystemPath: prompt("answer-system.md"),
	contextFormatPath: prompt("context-format.md"),
	jobScannerSystemPath: prompt("job-scanner-system.md"),
	jobNuggetSystemPath: prompt("job-nugget-system.md"),
};

export const TEST_SCHEMA = {
	nodeTypes: [
		{ name: "screen", description: "A UI screen." },
		{ name: "api", description: "An API." },
		{ name: "person", description: "A person." },
	],
	relationshipTypes: [
		{ name: "uses", description: "Source uses target." },
		{ name: "invokes", description: "Source calls target." },
		{ name: "owned_by", description: "Source is owned by target." },
	],
};

// Wraps records in the extraction block markers.
export function records(...lines: string[]): string {
	return ["<start#$#$>", ...lines, "</end#$#$>"].join("\n");
}

// An LLM provider whose next answer is set by the test. Every request is recorded in order (extractions and
// Ask answers alike); every request gets `nextResponse`.
export interface ScriptedLlm {
	nextResponse: string;
	requests: TextRequest[];
	generateText(request: TextRequest): Promise<string>;
}

export function createScriptedLlm(): ScriptedLlm {
	return {
		nextResponse: records(),
		requests: [],
		async generateText(request: TextRequest) {
			this.requests.push(request);
			return this.nextResponse;
		},
	};
}

// `adminPassword` enables the admin panel (its hash goes into config.admin.passwordHash). `scope` is config.scope
// (which kinds of scope are switched on; process-wide, so one setting per test file). `graphCapabilities` and
// `vectorCapabilities` replace the stores' declared optional features (src/core/capabilities.ts). `search` is
// config.search; with `vector: false` MindMesh makes its own (empty) vector store, and `vectorStore` stays unused.
export async function createTestServices({ mode = "auto", adminPassword = "", scope = undefined, search = undefined, graphCapabilities = null, vectorCapabilities = null }: {
	mode?: "auto" | "hitl";
	adminPassword?: string;
	scope?: { nodes?: boolean; relations?: boolean };
	search?: SearchConfig;
	graphCapabilities?: Record<string, boolean> | null;
	vectorCapabilities?: Record<string, boolean> | null;
} = {}) {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), "mindmesh-test-"));
	const schemaPath = path.join(directory, "graphSchema.json");
	// Only what the services read: the stores and the LLM are passed in.
	const config = {
		schema: { path: schemaPath },
		prompts: TEST_PROMPT_PATHS,
		ingestion: { mode, hitlDefaultUserName: "test-user", contextEnabled: true, contextTopK: 5, contextDepth: 1 },
		rag: { topK: 5, depth: 1, memory: { enabled: false, maxMessages: 12, maxMessageChars: 2000 } },
		logging: { enabled: false, directory },
		admin: { passwordHash: adminPassword ? hashPassword(adminPassword) : "" },
		scope,
		search,
	} as MindMeshConfig;
	const writeSchema = (schema: object = TEST_SCHEMA): void => fs.writeFileSync(schemaPath, `${JSON.stringify(schema, null, "\t")}\n`);
	writeSchema();

	const graphStore = new MemoryGraphStore({ textSearch: search?.bm25 !== false });
	const vectorStore = createMemoryVectorStore();
	const appDataStore = new SqliteAppDataStore(":memory:", { textSearch: search?.bm25 !== false });
	if (graphCapabilities) {
		graphStore.capabilities = graphCapabilities;
	}
	if (vectorCapabilities) {
		Object.assign(vectorStore, { capabilities: vectorCapabilities });
	}
	const llmProvider = createScriptedLlm();
	const services = await createMindMesh(config, { graphStore, vectorStore: search?.vector === false ? undefined : vectorStore, appDataStore, llmProvider });

	return {
		...services,
		// The concrete test doubles, with their test helpers (seed, failNext, requests, ...).
		graphStore,
		vectorStore,
		appDataStore,
		llmProvider,
		schemaPath,
		directory,
		readSchema: (): GraphSchemaFile & { nodeTypes: SchemaTypeEntry[]; relationshipTypes: SchemaTypeEntry[] } => JSON.parse(fs.readFileSync(schemaPath, "utf8")),
		reset(): void {
			graphStore.reset();
			vectorStore.reset();
			void appDataStore.proposals.clear();
			llmProvider.nextResponse = records();
			llmProvider.requests.length = 0;
			services.ingestionService.ingestion.mode = mode;
			writeSchema();
		},
		cleanUp(): void {
			void graphStore.close();
			void appDataStore.close();
			fs.rmSync(directory, { recursive: true, force: true });
		},
	};
}

export type TestServices = Awaited<ReturnType<typeof createTestServices>>;

// A JSON response; the tests' assertions check the body's shape, so it is left untyped.
export interface JsonResponse {
	status: number;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	body: any;
}

// Starts an Express app on a random port and returns a small JSON client for it.
export async function startHttp(app: Express) {
	const server = await new Promise<Server>((resolve) => {
		const listening = app.listen(0, () => resolve(listening));
	});
	const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	async function request(method: string, url: string, body?: unknown): Promise<JsonResponse> {
		const response = await fetch(baseUrl + url, {
			method,
			headers: body === undefined ? {} : { "content-type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		return { status: response.status, body: await response.json().catch(() => null) };
	}
	return {
		baseUrl,
		request,
		get: (url: string) => request("GET", url),
		post: (url: string, body?: unknown) => request("POST", url, body),
		put: (url: string, body?: unknown) => request("PUT", url, body),
		del: (url: string, body?: unknown) => request("DELETE", url, body),
		close: () => new Promise<void>((resolve) => server.close(() => resolve())),
	};
}

// The text of an MCP tool result's first content item (the SDK types a result's content loosely).
export function toolText(result: unknown): string {
	const content = (result as { content?: { text?: string }[] }).content ?? [];
	return content[0]?.text ?? "";
}

// The client startHttp() returns.
export type TestHttp = Awaited<ReturnType<typeof startHttp>>;

// A stored node record with no scope (the stores read a missing scope as an empty one).
export const node = (name: string, type: string, label = name, description = ""): GraphNode => ({ id: `node:${name}`, name, label, type, description, scope: [] });

// Same id scheme as normalizeGraphPayload(): rel:<12-char sha1 of sourceId:relation:targetId>.
export function relationId(sourceName: string, relationType: string, targetName: string): string {
	const hash = crypto.createHash("sha1").update(`node:${sourceName}:${relationType}:node:${targetName}`).digest("hex").slice(0, 12);
	return `rel:${hash}`;
}

export const relation = (sourceName: string, relationType: string, targetName: string, information = ""): GraphRelation => ({
	id: relationId(sourceName, relationType, targetName),
	sourceId: `node:${sourceName}`,
	targetId: `node:${targetName}`,
	relation: relationType,
	information,
	description: "",
	scope: [],
});

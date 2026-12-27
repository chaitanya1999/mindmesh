// Services over hand-written fake stores that implement only what each test reaches, for tests of one service
// path at a time. Tests of the whole app use testServices.ts (in-memory stores) instead.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { MindMeshConfig } from "../../src/core/contracts/config.ts";
import type { DebugLogger, LlmProvider, TextRequest } from "../../src/core/contracts/providers.ts";
import type { GraphNode, GraphRelation, StoredGraph } from "../../src/core/contracts/records.ts";
import type { GraphStore, VectorStore } from "../../src/core/contracts/stores.ts";
import type { AppliedGraph } from "../../src/core/graph/graphWriteService.ts";
import { formatGraphRecords } from "../../src/core/ingestion/recordSyntax.ts";
import { IngestionService } from "../../src/core/ingestion/ingestionService.ts";
import { loadPrompts, type Prompts } from "../../src/core/prompts/promptRegistry.ts";
import { GraphSearch } from "../../src/core/search/graphSearch.ts";
import { HitlService, type PendingProposal } from "../../src/core/proposals/hitlService.ts";
import { ProposalStorage, type ProposalIndex } from "../../src/core/proposals/proposalStorage.ts";
import { SqliteAppDataStore } from "../../src/adapters/sqlite/sqliteAppDataStore.ts";
import { TEST_PROMPT_PATHS } from "./testServices.ts";

// The schema the record tests normalize against.
export const PARSER_SCHEMA = {
	path: "",
	nodeTypes: [
		{ name: "screen", description: "UI screen." },
		{ name: "api", description: "API." },
	],
	relationshipTypes: [
		{ name: "uses", description: "Uses target." },
	],
};

// The schema file the service tests run with.
export const SERVICE_SCHEMA = {
	...PARSER_SCHEMA,
	nodeTypes: [
		...PARSER_SCHEMA.nodeTypes,
		{ name: "person", description: "Human individual." },
	],
	relationshipTypes: [
		...PARSER_SCHEMA.relationshipTypes,
		{ name: "contains", description: "Source contains target." },
		{ name: "manages", description: "Source manages target." },
		{ name: "owned_by", description: "Source is owned by target." },
		{ name: "requested_by", description: "Source was requested by target." },
	],
};

export const EXTRACTION_TEMPLATE = "Schema:\n{{GRAPH_SCHEMA}}\nContext:\n{{EXISTING_GRAPH_CONTEXT}}\nInput:\n{{USER_INPUT}}";

export const quietLogger: DebugLogger = { enabled: false, path: null, log() {}, section() {}, json() {} };

// An HTTP-style error as the services throw it.
export type HttpError = Error & { code?: string; status?: number; expose?: boolean };

// Prompts from the repository's prompt files over a temp copy of SERVICE_SCHEMA. `base` is what loadPrompts()
// returns; `prompts` also sets the schema and the short extraction template the service tests check against.
export async function createServicePrompts(): Promise<{ base: Prompts; prompts: Prompts; cleanUp(): Promise<void> }> {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), "kg-schema-"));
	const schemaPath = path.join(directory, "graphSchema.json");
	await fs.writeFile(schemaPath, `${JSON.stringify(SERVICE_SCHEMA, null, "\t")}\n`, "utf8");
	const base = loadPrompts({ schema: { path: schemaPath }, prompts: TEST_PROMPT_PATHS } as Pick<MindMeshConfig, "schema" | "prompts">);
	return {
		base,
		prompts: { ...base, graphSchema: { ...SERVICE_SCHEMA, path: schemaPath }, extractionSystemTemplate: EXTRACTION_TEMPLATE },
		cleanUp: () => fs.rm(directory, { recursive: true, force: true }),
	};
}

// Shape returned by Neo4jGraphStore.applyGraph().
export function storedFrom(graph: { nodes?: GraphNode[]; relations?: GraphRelation[] }): StoredGraph {
	return { nodes: graph.nodes ?? [], relations: graph.relations ?? [], deletedNodeIds: [], deletedRelationIds: [] };
}

// A proposal index that indexes nothing and finds nothing; a test that needs hits passes its own methods.
export function quietProposalIndex(overrides: Partial<ProposalIndex> = {}): ProposalIndex {
	return {
		async upsertProposalIndex() {},
		async deleteProposalIndex() {},
		async queryProposalIndex() {
			return [];
		},
		async clearProposalIndex() {
			return [];
		},
		...overrides,
	};
}

// Proposals in an in-memory SQLite app data store, over a quiet (or the given) proposal index.
export function memoryProposals(index: Partial<ProposalIndex> = {}): ProposalStorage {
	return new ProposalStorage({ appData: new SqliteAppDataStore(":memory:"), index: quietProposalIndex(index) });
}

// IngestionService over fake stores that implement only what each test reaches. Proposals go to an in-memory
// SQLite store unless the test passes its own. The search by words finds nothing unless the test's graph store has it.
export function ingestionWith({ graphStore, vectorStore, proposals, ...options }: Omit<ConstructorParameters<typeof IngestionService>[0], "graphStore" | "graphSearch" | "proposals"> & {
	graphStore: Partial<GraphStore>;
	vectorStore: Partial<VectorStore>;
	proposals?: ProposalStorage;
}): IngestionService {
	const graphSearch = new GraphSearch({
		graphStore: { textSearchNodes: async () => [], ...graphStore } as GraphStore,
		vectorStore: vectorStore as VectorStore,
	});
	return new IngestionService({ ...options, graphStore: graphStore as GraphStore, graphSearch, proposals: proposals ?? memoryProposals() });
}

// HitlService around a bare IngestionService, for tests that build the ingestion service with fake stores.
export function hitlFor(ingestionService: IngestionService): HitlService {
	return new HitlService({
		ingestionService,
		graphStore: ingestionService.graphStore,
		vectorStore: ingestionService.graphSearch.vectorStore as VectorStore,
		schemaConfig: { schema: ingestionService.prompts.graphSchema },
	});
}

// The proposal an ingest stored; fails when the ingest applied the graph instead.
export function pendingOf(result: AppliedGraph | PendingProposal): PendingProposal {
	if (!("hitlNote" in result)) {
		throw new Error("The ingest should have stored a proposal.");
	}
	return result;
}

// The fakes describe the model's answer as an extraction (graph object) or as raw text; asTextLlm() turns either
// into a text-only LLM provider (LlmProvider.generateText), so core parses the records as in production.
export type FakeRecord = Record<string, unknown>;
export interface FakeGraph {
	nodes?: FakeRecord[];
	relations?: FakeRecord[];
	nodeDeletes?: FakeRecord[];
	relationDeletes?: FakeRecord[];
	schemaSuggestions?: unknown;
}
export interface FakeModel {
	extractGraph?(request: TextRequest): Promise<FakeGraph>;
	extractGraphWithRawResponse?(request: TextRequest): Promise<{ rawResponse: string; graph?: FakeGraph }>;
}

export function asTextLlm(fake: FakeModel): LlmProvider {
	return {
		async generateText(request) {
			if (fake.extractGraphWithRawResponse) {
				return (await fake.extractGraphWithRawResponse(request)).rawResponse;
			}
			const extraction = await fake.extractGraph!(request);
			const byName = (record: FakeRecord) => ({ ...record, sourceId: record.sourceName ?? record.sourceId, targetId: record.targetName ?? record.targetId });
			// The fakes name records the way the model writes them (by name, without ids).
			return formatGraphRecords({
				...extraction,
				relations: (extraction.relations ?? []).map(byName),
				relationDeletes: (extraction.relationDeletes ?? []).map(byName),
			} as Parameters<typeof formatGraphRecords>[0]);
		},
	};
}


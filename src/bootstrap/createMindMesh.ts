import { AdminService } from "../core/admin/adminService.ts";
import { GraphReadService } from "../core/graph/graphReadService.ts";
import { GraphWriteService } from "../core/graph/graphWriteService.ts";
import { GraphSearch } from "../core/search/graphSearch.ts";
import { searchSettings } from "../core/search/searchSettings.ts";
import { createGraphStore } from "../adapters/graph/providerFactory.ts";
import { HitlService } from "../core/proposals/hitlService.ts";
import { ProposalStorage } from "../core/proposals/proposalStorage.ts";
import { IngestionService } from "../core/ingestion/ingestionService.ts";
import { KgJobsService } from "../core/jobs/kgJobsService.ts";
import { createLlmProvider } from "../adapters/llm/providerFactory.ts";
import { loadPrompts } from "../core/prompts/promptRegistry.ts";
import { HybridRagService } from "../core/rag/hybridRagService.ts";
import { setScopeSettings } from "../core/contracts/scope.ts";
import { storeCapabilities } from "../core/capabilities.ts";
import { createVectorStore } from "../adapters/chroma/providerFactory.ts";
import { createAppDataStore } from "../adapters/sqlite/providerFactory.ts";
import { PROJECT_ROOT } from "../core/config.ts";
import type { AppDataStore } from "../core/contracts/appData.ts";
import type { MindMeshConfig } from "../core/contracts/config.ts";
import type { LlmProvider } from "../core/contracts/providers.ts";
import type { GraphStore, VectorStore } from "../core/contracts/stores.ts";
import type { Prompts } from "../core/prompts/promptRegistry.ts";

export interface MindMeshOverrides {
	// false: create no LLM provider (the MCP server).
	withLlm?: boolean;
	// Use this configured LLM provider instead of llm.provider (CLI --provider).
	llmProviderName?: string;
	prompts?: Prompts;
	// null means "no LLM"; undefined creates the configured one.
	llmProvider?: LlmProvider | null;
	graphStore?: GraphStore;
	vectorStore?: VectorStore;
	appDataStore?: AppDataStore;
}

// Composition root: the one place that knows both the engine (src/core) and the adapters (src/adapters). It
// reads the config, creates the configured adapters, passes them into the core services, and returns them; core
// itself never imports an adapter. The web server, the MCP server and the CLIs call it once at startup.
// `overrides` replaces individual parts (tests pass in-memory stores and a fake LLM).
// `withLlm: false` creates no LLM provider; the MCP server uses it, because the calling agent does the reasoning.
// Async because the factories load only the configured adapters (and their npm packages) on demand.
export async function createMindMesh(config: MindMeshConfig, overrides: MindMeshOverrides = {}) {
	const { withLlm = true, llmProviderName } = overrides;
	// Process-wide: which kinds of scope are in use (config scope.nodes / scope.relations).
	setScopeSettings(config.scope);
	// Checked before anything is opened: a wrong search setting stops the start.
	searchSettings(config.search);
	const prompts = overrides.prompts ?? loadPrompts(config);
	const llmProvider = overrides.llmProvider !== undefined
		? overrides.llmProvider
		: (withLlm ? await createLlmProvider(config, llmProviderName) : null);
	const graphStore = overrides.graphStore ?? await createGraphStore(config, { baseDir: PROJECT_ROOT });
	const vectorStore = overrides.vectorStore ?? await createVectorStore(config);
	const graphWriteService = new GraphWriteService({ graphStore, vectorStore });
	const appDataStore = overrides.appDataStore ?? await createAppDataStore(config, { baseDir: PROJECT_ROOT });
	const proposalStorage = new ProposalStorage({ appData: appDataStore, index: vectorStore, settings: config.search });
	const graphSearch = new GraphSearch({ graphStore, vectorStore, settings: config.search });
	const graphReadService = new GraphReadService({ graphStore, vectorStore, graphSearch, schemaConfig: config });

	const ingestionService = new IngestionService({
		llmProvider,
		graphStore,
		graphSearch,
		proposals: proposalStorage,
		prompts,
		logging: config.logging,
		// Ingestion context settings that are not configured fall back to the Ask (rag) settings.
		ingestion: {
			...config.ingestion,
			contextTopK: config.ingestion?.contextTopK ?? config.rag?.topK,
			contextDepth: config.ingestion?.contextDepth ?? config.rag?.depth,
		},
	});
	const hitlService = new HitlService({
		ingestionService,
		graphStore,
		vectorStore,
		proposals: proposalStorage,
		graphWriter: graphWriteService,
		schemaConfig: config,
		logging: config.logging,
	});
	const adminService = new AdminService({ config, graphStore, vectorStore, graphReadService, graphWriteService, hitlService });
	const ragService = new HybridRagService({
		llmProvider,
		graphStore,
		graphSearch,
		proposals: proposalStorage,
		prompts,
		topK: config.rag?.topK,
		proposalTopK: config.rag?.proposalTopK,
		depth: config.rag?.depth,
		logging: config.logging,
		memoryEnabled: config.rag?.memory?.enabled,
		memoryMaxMessages: config.rag?.memory?.maxMessages,
		memoryMaxMessageChars: config.rag?.memory?.maxMessageChars,
	});
	const jobsService = new KgJobsService({
		llmProvider,
		graphStore,
		prompts,
		schemaConfig: config,
	});

	return {
		config,
		prompts,
		llmProvider,
		graphStore,
		vectorStore,
		appDataStore,
		// Optional features the configured stores support (src/core/capabilities.ts).
		capabilities: storeCapabilities(graphStore, vectorStore),
		graphSearch,
		graphReadService,
		graphWriteService,
		proposalStorage,
		ingestionService,
		hitlService,
		adminService,
		ragService,
		jobsService,
		async close(): Promise<void> {
			await graphStore.close?.();
			await vectorStore.close?.();
			await appDataStore.close();
		},
	};
}

// What createMindMesh() returns: the config, the stores and the services.
export type MindMesh = Awaited<ReturnType<typeof createMindMesh>>;

// Chroma server maintenance (`npm run kg:clear-chroma`) builds only the Chroma store, not the whole setup.
export { createChromaMaintenanceStore } from "../adapters/chroma/providerFactory.ts";

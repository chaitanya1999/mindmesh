import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { getConfig } from "../../core/config.ts";
import { createMindMesh } from "../../bootstrap/createMindMesh.ts";
import type { MindMesh } from "../../bootstrap/createMindMesh.ts";
import { isMainModule } from "../../shared/process.ts";
import { storeCapabilities } from "../../core/capabilities.ts";
import { serverInstructions } from "./instructions.ts";
import { registerResources } from "./resources.ts";
import { scopeArguments, toolRegistrar } from "./toolSupport.ts";
import type { ToolContext } from "./toolSupport.ts";
import { registerGraphTools } from "./tools/graphTools.ts";
import { registerIngestTools } from "./tools/ingestTools.ts";
import { registerProposalTools, registerReviewDecisionTools } from "./tools/proposalTools.ts";

// MCP server for coding agents. The agent does all reasoning: MindMesh retrieves context, hands out its
// extraction prompts, and stores the agent's records through the same HITL path as the web UI. Transport only:
// the logic lives in GraphReadService, HitlService, IngestionService, and HybridRagService.

// Builds the MCP server with its tools and resources, without connecting a transport, so tests can use
// an in-memory transport. Tools are registered in this order (agents see the list in it): graph reads,
// proposal reads, proposing, then review decisions, which exist only when config.mcp.allowReviewDecisions is true.
export function createMcpServer(services: MindMesh): McpServer {
	// There is no LLM provider: the calling agent performs all reasoning, and these services are used only
	// for retrieval, normalization, and persistence.
	const { config, graphStore, vectorStore, hitlService } = services;
	const allowReviewDecisions = config.mcp?.allowReviewDecisions === true;
	// Tools for optional store features are registered only when the configured stores support them.
	const capabilities = services.capabilities ?? storeCapabilities(graphStore, vectorStore);
	const scopes = scopeArguments(hitlService.currentSchema());

	const server = new McpServer(
		{
			name: "mindmesh",
			version: "0.2.0",
			description: "MindMesh knowledge graph: explore approved knowledge and pending proposals, and propose new knowledge through human review (HITL). The calling agent performs all reasoning.",
		},
		{
			capabilities: {
				tools: {},
				resources: {},
			},
			instructions: serverInstructions({ capabilities, scopes, allowReviewDecisions }),
		},
	);

	const context: ToolContext = { services, capabilities, scopes, ...toolRegistrar(server) };
	registerGraphTools(context);
	registerProposalTools(context);
	registerIngestTools(context);
	if (allowReviewDecisions) {
		registerReviewDecisionTools(context);
	}
	registerResources(server, services);

	return server;
}

// ---------------------------------------------------------------------------
// Startup / shutdown
// ---------------------------------------------------------------------------

async function main() {
	// stdout carries the MCP protocol; anything else printed there would corrupt it. Services log steps with
	// console.log, so all console output goes to stderr in this process.
	console.log = (...args) => console.error(...args);
	console.info = (...args) => console.error(...args);

	const services = await createMindMesh(getConfig(), { withLlm: false });
	const server = createMcpServer(services);

	async function shutdown() {
		try {
			await services.close();
		} catch {}
		process.exit(0);
	}

	process.on("SIGINT", shutdown);
	process.on("SIGTERM", shutdown);

	const transport = new StdioServerTransport();
	await server.connect(transport);
}

if (isMainModule(import.meta.url)) {
	await main();
}

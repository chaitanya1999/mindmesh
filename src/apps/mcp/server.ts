import { Console } from "node:console";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { getConfig, PROJECT_ROOT } from "../../core/config.ts";
import { createMindMesh } from "../../bootstrap/createMindMesh.ts";
import type { MindMesh } from "../../bootstrap/createMindMesh.ts";
import { isMainModule } from "../../shared/process.ts";
import { storeCapabilities } from "../../core/capabilities.ts";
import { serverInstructions } from "./instructions.ts";
import { registerResources } from "./resources.ts";
import { proposalAuthor, scopeArguments, toolRegistrar } from "./toolSupport.ts";
import type { ToolContext } from "./toolSupport.ts";
import { registerGraphTools } from "./tools/graphTools.ts";
import { registerIngestTools } from "./tools/ingestTools.ts";
import { registerJobTools } from "./tools/jobTools.ts";
import { registerProposalTools, registerReviewDecisionTools } from "./tools/proposalTools.ts";

// MCP server for coding agents. The agent does all reasoning: MindMesh retrieves context, hands out its
// extraction prompts, and stores the agent's records through the same HITL path as the web UI. Transport only:
// the logic lives in GraphReadService, HitlService, IngestionService, and HybridRagService.

// Builds the MCP server with its tools and resources, without connecting a transport, so tests can use
// an in-memory transport. Tools are registered in this order (agents see the list in it): graph reads,
// proposal reads, proposing, graph jobs, then review decisions, which exist only when config.mcp.allowReviewDecisions is true.
export function createMcpServer(services: MindMesh): McpServer {
	// There is no LLM provider: the calling agent performs all reasoning, and these services are used only
	// for retrieval, normalization, and persistence.
	const { config, graphStore, vectorStore, hitlService, graphSearch } = services;
	const search = graphSearch.settings;
	const allowReviewDecisions = config.mcp?.allowReviewDecisions === true;
	// Tools for optional store features are registered only when the configured stores support them.
	const capabilities = services.capabilities ?? storeCapabilities(graphStore, vectorStore);
	const scopes = scopeArguments(hitlService.currentSchema());
	const author = proposalAuthor(config.mcp?.userName);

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
			instructions: serverInstructions({ capabilities, scopes, search, asksUserName: author.asksUser, allowReviewDecisions }),
		},
	);

	const context: ToolContext = { services, search, capabilities, scopes, author, ...toolRegistrar(server) };
	registerGraphTools(context);
	registerProposalTools(context);
	registerIngestTools(context);
	registerJobTools(context);
	if (allowReviewDecisions) {
		registerReviewDecisionTools(context);
	}
	registerResources(server, services);

	return server;
}

// ---------------------------------------------------------------------------
// Startup / shutdown
// ---------------------------------------------------------------------------

// Why: over stdio, stdout IS the MCP connection. The agent reads every line on it as a JSON protocol message, so
// one stray line (a service logging "Indexing 3 vectors", a library's debug output) breaks the message or the
// connection, and the cause is hard to see from the agent's side. stderr is the agent's log, safe for anything.
//
// How: every console method of this process is replaced by the same method of a console whose output and errors
// both go to stderr. Replacing only console.log is not enough: in Node, console.debug, dir, table, trace, group,
// count and time write to stdout on their own, without going through console.log. The methods are copied onto
// the existing console object rather than replacing globalThis.console, so code that kept a reference to it is
// covered too. The MCP SDK writes protocol messages to process.stdout directly, which this does not touch.
// Not covered: code that writes to process.stdout itself, or saved a console method before this runs.
export function routeConsoleToStderr(): void {
	const stderrConsole = new Console({ stdout: process.stderr, stderr: process.stderr });
	const target = console as unknown as Record<string, unknown>;
	for (const [name, method] of Object.entries(stderrConsole)) {
		if (typeof method === "function") {
			target[name] = method;
		}
	}
}

async function main() {
	// First, before any service or driver can print anything.
	routeConsoleToStderr();
	// Relative paths in config.json (prompts, schema, logs) mean the repository, wherever the server was started.
	process.chdir(PROJECT_ROOT);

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

import type { LlmProvider } from "../contracts/providers.ts";
import type { GraphNode } from "../contracts/records.ts";
import { formatScope, scopeEnabled } from "../contracts/scope.ts";
import type { ExpandedGraph, GraphStore } from "../contracts/stores.ts";
import { generateAnswer } from "../llm/llmRequests.ts";
import { buildJobSystemPrompt } from "../prompts/promptRegistry.ts";
import type { Prompts } from "../prompts/promptRegistry.ts";
import { loadGraphSchema } from "../schema/graphSchema.ts";
import type { GraphSchema, SchemaSource } from "../schema/graphSchema.ts";

export type JobType = "scanner" | "nugget";

// What a job sends to the LLM: the web job sends it to the server LLM, the MCP tool hands it to the agent.
export interface PreparedJob {
	jobType: JobType;
	anchorNode: GraphNode;
	depth: number;
	graph: ExpandedGraph;
	systemPrompt: string;
	prompt: string;
}

export interface JobResult {
	jobType: JobType;
	anchorNode: GraphNode;
	depth: number;
	graph: ExpandedGraph;
	outputMarkdown: string;
	startedAt: string;
	completedAt: string;
}

export const JOB_TYPES: readonly JobType[] = ["scanner", "nugget"];

function jobLabel(jobType: JobType): string {
	return jobType === "scanner" ? "Graph scanner" : "Knowledge nugget";
}

function errorWithStatus(message: string, status: number): Error & { status: number } {
	return Object.assign(new Error(message), { status });
}

function graphStats(graph: ExpandedGraph): string {
	return `${graph.nodes?.length ?? 0} node(s), ${graph.relations?.length ?? 0} relation(s)`;
}

function relationPhrase(relation: unknown): string {
	return String(relation ?? "").replaceAll("_", " ");
}

function sentence(value: unknown): string {
	const text = String(value ?? "").trim();
	if (!text) {
		return "";
	}

	return /[.!?]$/.test(text) ? text : `${text}.`;
}

function formatJobGraphContext(graph: ExpandedGraph): string {
	const nodes = graph.nodes ?? [];
	const relations = graph.relations ?? [];
	const nodeById = new Map(nodes.map((node) => [node.id, node]));
	const nodeLines = nodes.map((node) => [
		`- ${node.id}: ${node.label || node.name || node.id}`,
		`type=${node.type || ""}`,
		`name=${node.name || ""}`,
		node.description ? `description=${sentence(node.description)}` : "",
		scopeEnabled("node") && node.scope?.length ? `scope=${formatScope(node.scope)}` : "",
		node.metadata ? `metadata=${node.metadata}` : "",
	].filter(Boolean).join(" | "));
	const relationLines = relations.map((relation) => {
		const source = nodeById.get(relation.sourceId);
		const target = nodeById.get(relation.targetId);
		return [
			`- ${relation.id}: ${source?.label || relation.sourceId} (${relation.sourceId}) ${relationPhrase(relation.relation)} ${target?.label || relation.targetId} (${relation.targetId}).`,
			relation.information ? `Information: ${sentence(relation.information)}` : "",
			relation.description ? `Description: ${sentence(relation.description)}` : "",
			scopeEnabled("relation") && relation.scope?.length ? `Scope: ${formatScope(relation.scope)}.` : "",
			relation.metadata ? `Metadata: ${relation.metadata}` : "",
		].filter(Boolean).join(" ");
	});

	return [
		"Nodes:",
		nodeLines.length > 0 ? nodeLines.join("\n") : "- No nodes found.",
		"",
		"Relations:",
		relationLines.length > 0 ? relationLines.join("\n") : "- No relations found.",
	].join("\n");
}

function buildJobPrompt({ anchorNode, depth, graph, jobType }: { anchorNode: GraphNode; depth: number; graph: ExpandedGraph; jobType: JobType }): string {
	const graphContext = formatJobGraphContext(graph);
	return [
		`Job: ${jobLabel(jobType)}`,
		`Anchor node: ${anchorNode.label || anchorNode.name || anchorNode.id} (${anchorNode.id})`,
		`Neighborhood depth: ${depth}`,
		`Neighborhood size: ${graphStats(graph)}`,
		"",
		"Graph neighborhood:",
		graphContext,
		"",
		"Produce the requested job output now.",
	].join("\n");
}

function isJobType(value: unknown): value is JobType {
	return (JOB_TYPES as readonly unknown[]).includes(value);
}

function fallbackSystemPrompt(jobType: JobType): string {
	if (jobType === "scanner") {
		return "Inspect the graph neighborhood for knowledge graph quality risks. Cite node and relation IDs.";
	}

	return "Write one concise daily knowledge nugget from the supplied graph neighborhood. Cite node and relation IDs where helpful.";
}

export class KgJobsService {
	graphStore: GraphStore;
	llmProvider: LlmProvider | null;
	prompts: Partial<Prompts>;
	schemaConfig: SchemaSource;

	// `schemaConfig` locates the schema file, read for every job so a schema edit applies at once; without it the
	// schema loaded with the prompts is used.
	constructor({ graphStore, llmProvider, prompts = {}, schemaConfig = null }: { graphStore: GraphStore; llmProvider: LlmProvider | null; prompts?: Partial<Prompts>; schemaConfig?: SchemaSource }) {
		this.graphStore = graphStore;
		this.llmProvider = llmProvider;
		this.prompts = prompts;
		this.schemaConfig = schemaConfig;
	}

	currentSchema(): GraphSchema {
		if (this.schemaConfig) {
			return loadGraphSchema(this.schemaConfig);
		}
		return this.prompts.graphSchema ?? { path: "", nodeTypes: [], relationshipTypes: [] };
	}

	async getAnchorNode(nodeId: string): Promise<GraphNode> {
		if (nodeId) {
			const node = await this.graphStore.getNode(nodeId);
			if (!node) {
				throw errorWithStatus(`Node ${nodeId} was not found.`, 404);
			}

			return node;
		}

		if (typeof this.graphStore.getRandomNode !== "function") {
			throw errorWithStatus("Graph store does not support random node selection.", 501);
		}

		const node = await this.graphStore.getRandomNode();
		if (!node) {
			throw errorWithStatus("The graph does not contain any active nodes to inspect.", 404);
		}

		return node;
	}

	// The job's prompt file rendered with the current schema and the types that occur in this neighbourhood.
	systemPromptFor(jobType: JobType, graph: ExpandedGraph): string {
		const template = (jobType === "scanner" ? this.prompts.jobScannerSystem : this.prompts.jobNuggetSystem) || fallbackSystemPrompt(jobType);
		return buildJobSystemPrompt(template, this.currentSchema(), {
			nodeTypes: (graph.nodes ?? []).map((node) => node.type),
			relationTypes: (graph.relations ?? []).map((relation) => relation.relation),
		});
	}

	// The anchor node (the given one, or a random one), its neighbourhood and the prompts, without calling an
	// LLM. runJob() sends them to the server LLM; MCP get_job_prompt returns them to the agent.
	async prepareJob({ jobType, depth = 2, nodeId = "" }: { jobType?: unknown; depth?: number; nodeId?: string } = {}): Promise<PreparedJob> {
		if (!isJobType(jobType)) {
			throw errorWithStatus(`Unsupported job type: ${jobType}.`, 400);
		}

		const anchorNode = await this.getAnchorNode(String(nodeId ?? "").trim());
		const graph = await this.graphStore.expandFromNodes([anchorNode.id], depth);
		return {
			jobType,
			anchorNode,
			depth,
			graph,
			systemPrompt: this.systemPromptFor(jobType, graph),
			prompt: buildJobPrompt({ anchorNode, depth, graph, jobType }),
		};
	}

	async runJob({ jobType, depth = 2, nodeId = "" }: { jobType?: unknown; depth?: number; nodeId?: string } = {}): Promise<JobResult> {
		if (!isJobType(jobType)) {
			throw errorWithStatus(`Unsupported job type: ${jobType}.`, 400);
		}
		if (!this.llmProvider) {
			throw errorWithStatus("Graph jobs need an LLM provider; none is configured.", 501);
		}

		const startedAt = new Date().toISOString();
		const { anchorNode, graph, systemPrompt, prompt } = await this.prepareJob({ jobType, depth, nodeId });
		const outputMarkdown: string = await generateAnswer(this.llmProvider, { systemPrompt, prompt });
		const completedAt = new Date().toISOString();

		return {
			jobType,
			anchorNode,
			depth,
			graph,
			outputMarkdown: String(outputMarkdown ?? "").trim(),
			startedAt,
			completedAt,
		};
	}
}

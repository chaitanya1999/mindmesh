import type { LlmProvider } from "../contracts/providers.ts";
import type { GraphNode } from "../contracts/records.ts";
import type { ExpandedGraph, GraphStore } from "../contracts/stores.ts";
import { generateAnswer } from "../llm/llmRequests.ts";
import type { Prompts } from "../prompts/promptRegistry.ts";

export type JobType = "scanner" | "nugget";

export interface JobResult {
	jobType: JobType;
	anchorNode: GraphNode;
	depth: number;
	graph: ExpandedGraph;
	outputMarkdown: string;
	startedAt: string;
	completedAt: string;
}

const JOB_TYPES = new Set<unknown>(["scanner", "nugget"]);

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
		node.metadata ? `metadata=${node.metadata}` : "",
	].filter(Boolean).join(" | "));
	const relationLines = relations.map((relation) => {
		const source = nodeById.get(relation.sourceId);
		const target = nodeById.get(relation.targetId);
		return [
			`- ${relation.id}: ${source?.label || relation.sourceId} (${relation.sourceId}) ${relationPhrase(relation.relation)} ${target?.label || relation.targetId} (${relation.targetId}).`,
			relation.information ? `Information: ${sentence(relation.information)}` : "",
			relation.description ? `Description: ${sentence(relation.description)}` : "",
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
	return JOB_TYPES.has(value);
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

	constructor({ graphStore, llmProvider, prompts = {} }: { graphStore: GraphStore; llmProvider: LlmProvider | null; prompts?: Partial<Prompts> }) {
		this.graphStore = graphStore;
		this.llmProvider = llmProvider;
		this.prompts = prompts;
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

	systemPromptFor(jobType: JobType): string {
		if (jobType === "scanner") {
			return this.prompts.jobScannerSystem || fallbackSystemPrompt(jobType);
		}

		return this.prompts.jobNuggetSystem || fallbackSystemPrompt(jobType);
	}

	async runJob({ jobType, depth = 2, nodeId = "" }: { jobType?: unknown; depth?: number; nodeId?: string } = {}): Promise<JobResult> {
		if (!isJobType(jobType)) {
			throw errorWithStatus(`Unsupported job type: ${jobType}.`, 400);
		}
		if (!this.llmProvider) {
			throw errorWithStatus("Graph jobs need an LLM provider; none is configured.", 501);
		}

		const startedAt = new Date().toISOString();
		const anchorNode = await this.getAnchorNode(String(nodeId ?? "").trim());
		const graph = await this.graphStore.expandFromNodes([anchorNode.id], depth);
		const outputMarkdown: string = await generateAnswer(this.llmProvider, {
			systemPrompt: this.systemPromptFor(jobType),
			prompt: buildJobPrompt({
				anchorNode,
				depth,
				graph,
				jobType,
			}),
		});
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

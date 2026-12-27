import { previewText } from "../../shared/text.ts";
import { formatGraphContext } from "./graphContext.ts";
import type { LoggingConfig } from "../contracts/config.ts";
import type { DebugLogger, LlmProvider } from "../contracts/providers.ts";
import type { GraphNode, GraphRelation, ProposalHit } from "../contracts/records.ts";
import type { ScopeInput } from "../contracts/scope.ts";
import type { GraphStore } from "../contracts/stores.ts";
import type { GraphHit, GraphSearch } from "../search/graphSearch.ts";
import type { Prompts } from "../prompts/promptRegistry.ts";
import { createDebugLogger, errorDetails, logStep } from "../logging/debugLogger.ts";
import { loadGraphSchema } from "../schema/graphSchema.ts";
import { normalizeScopeFilter } from "../contracts/scope.ts";
import { buildAnswerSystemPrompt } from "../prompts/promptRegistry.ts";
import { generateAnswer } from "../llm/llmRequests.ts";
import { proposalDocument } from "../proposals/proposalDocument.ts";
import type { ProposalStorage } from "../proposals/proposalStorage.ts";

export interface MemoryMessage {
	role: "user" | "assistant";
	content: string;
}

type RetrievedGraph = { nodes: GraphNode[]; relations: GraphRelation[] };

export interface RetrievedContext {
	query: string;
	retrievalQuery: string;
	memoryMessages: MemoryMessage[];
	entryNodes: GraphHit[];
	graph: RetrievedGraph;
	context: string;
	unverifiedNotes: ProposalHit[];
	unverifiedContext: string;
	depth: number;
	scope: string;
}

export interface AskAnswer {
	answer: string;
	entryNodes: GraphHit[];
	graph: RetrievedGraph;
	context: string;
	depth: number;
	scope: string;
	sessionId?: string;
}

function formatConversationHistory(messages: MemoryMessage[]): string {
	return messages
	.map((message) => `${message.role === "assistant" ? "Assistant" : "User"}: ${message.content}`)
	.join("\n");
}

// The search text for nodes and proposals: the question, after the last chat messages when there are any.
function buildRetrievalQuery(query: string, memoryMessages: MemoryMessage[]): string {
	if (!memoryMessages.length) {
		return query;
	}

	return `Conversation so far:\n${formatConversationHistory(memoryMessages.slice(-6))}\n\nCurrent question:\n${query}`;
}

function normalizeMemoryMessages(messages: unknown, { maxMessages = 12, maxMessageChars = 2000 }: { maxMessages?: number; maxMessageChars?: number } = {}): MemoryMessage[] {
	if (!Array.isArray(messages)) {
		return [];
	}
	
	return messages
	.map((message: { role?: unknown; content?: unknown; text?: unknown } | null | undefined): MemoryMessage | null => {
		const content = String(message?.content ?? message?.text ?? "")
		.replace(/\s+/g, " ")
		.trim();
		if (!content) {
			return null;
		}
		
		return {
			role: message?.role === "assistant" ? "assistant" : "user",
			content: content.length > maxMessageChars
			? `${content.slice(0, maxMessageChars - 3)}...`
			: content,
		};
	})
	.filter((message): message is MemoryMessage => message !== null)
	.slice(-maxMessages);
}


function formatUnverifiedKnowledgeContext(notes: ProposalHit[] = []): string {
	if (!notes.length) {
		return "";
	}
	
	return notes.map((note, index) => {
		const suggestedBy = note.userName || "unknown";
		const status = note.status || "pending";
		
		return [
			`Unverified note ${index + 1}:`,
			`Suggested by: ${suggestedBy}`,
			`Status: ${status} verification`,
			`Note id: ${note.id}`,
			"",
			proposalDocument(note),
		].join("\n");
	}).join("\n\n");
}

function buildAnswerPrompt({ context, conversation, query, unverifiedContext = "" }: { context: string; conversation: string; query: string; unverifiedContext?: string }): string {
	const conversationSection = conversation
	? `Current chat session context:\n${conversation}\n\n`
	: "";
	const unverifiedSection = unverifiedContext
	? [
		"Unverified knowledge context:",
		"The following pending HITL/fleeting notes are not verified graph truth. Use them only if they are relevant to the question, and keep them separate from verified knowledge.",
		"",
		unverifiedContext,
	].join("\n")
	: "";
	
	return [
		`Verified graph context:\n${context}`,
		unverifiedSection,
		`${conversationSection}Current question: ${query}`,
		"Use the current chat session context only to resolve follow-up references, not as a source of truth. Use verified graph context as the factual source for verified claims. If unverified knowledge context is supplied and relevant, include it only under a separate unverified heading. Cite node IDs and relation IDs for graph-backed claims.",
		"Answer:",
	].filter(Boolean).join("\n\n");
}

export class HybridRagService {
	llmProvider: LlmProvider | null;
	graphStore: GraphStore;
	graphSearch: GraphSearch;
	proposals: ProposalStorage;
	prompts: Prompts;
	topK: number;
	proposalTopK: number;
	depth: number;
	logging: LoggingConfig | null;
	memoryEnabled: boolean;
	memoryMaxMessages: number;
	memoryMaxMessageChars: number;

	// topK and depth default to the ingestion context defaults when rag.topK / rag.depth are not configured.
	constructor({
		llmProvider,
		graphStore,
		graphSearch,
		proposals,
		prompts,
		topK = 5,
		proposalTopK = 5,
		depth = 1,
		logging = null,
		memoryEnabled = true,
		memoryMaxMessages = 12,
		memoryMaxMessageChars = 2000,
	}: {
		llmProvider: LlmProvider | null;
		graphStore: GraphStore;
		graphSearch: GraphSearch;
		proposals: ProposalStorage;
		prompts: Prompts;
		topK?: number;
		proposalTopK?: number;
		depth?: number;
		logging?: LoggingConfig | null;
		memoryEnabled?: boolean;
		memoryMaxMessages?: number;
		memoryMaxMessageChars?: number;
	}) {
		this.llmProvider = llmProvider;
		this.graphStore = graphStore;
		this.graphSearch = graphSearch;
		this.proposals = proposals;
		this.prompts = prompts;
		this.topK = topK;
		this.proposalTopK = proposalTopK;
		this.depth = depth;
		this.logging = logging;
		this.memoryEnabled = memoryEnabled;
		this.memoryMaxMessages = memoryMaxMessages;
		this.memoryMaxMessageChars = memoryMaxMessageChars;
	}

	// A scope filter value from a request ("" for none); unknown values are a 400 error.
	scopeFilter(scope: ScopeInput): string {
		return normalizeScopeFilter(scope, loadGraphSchema({ schema: this.prompts.graphSchema }));
	}

	// The retrieval of Ask, without the LLM: the formatted context and the data behind it. External agents (the
	// MCP server) call it directly and do their own reasoning; answer() passes its `debugLogger`, and only then
	// are the steps logged. `depth` overrides the configured expansion depth for this call (clamped to 0..4).
	// `scope` leaves out nodes, relations, and proposals scoped only to other values.
	async retrieveContext({
		query,
		memoryMessages: incomingMemoryMessages = [],
		includeUnverifiedKnowledge = false,
		depth: requestedDepth,
		scope: requestedScope = "",
		debugLogger = null,
	}: { query: string; memoryMessages?: unknown; includeUnverifiedKnowledge?: boolean; depth?: number; scope?: ScopeInput; debugLogger?: DebugLogger | null }): Promise<RetrievedContext> {
		const log = (message: string): void => {
			if (debugLogger) {
				logStep(debugLogger, `[ask] ${message}`);
			}
		};
		const scope = this.scopeFilter(requestedScope);
		const depth = requestedDepth === undefined ? this.depth : Math.max(0, Math.min(Number(requestedDepth) || 0, 4));
		const memoryMessages = this.memoryEnabled
			? normalizeMemoryMessages(incomingMemoryMessages, { maxMessages: this.memoryMaxMessages, maxMessageChars: this.memoryMaxMessageChars })
			: [];
		const retrievalQuery = buildRetrievalQuery(query, memoryMessages);
		log(`Loaded ${memoryMessages.length} browser session message(s).`);
		log(`Retrieval settings: topK=${this.topK}, proposalTopK=${this.proposalTopK}, depth=${depth}, scope=${scope || "none"}`);
		if (retrievalQuery !== query) {
			debugLogger?.section("Retrieval Query", retrievalQuery);
		}

		log("Searching for entry nodes by words and by meaning...");
		const entryNodes = await this.graphSearch.searchNodes(retrievalQuery, this.topK, { scope });
		const nodeIds = [...new Set(entryNodes.map((node) => node.id).filter(Boolean))];
		debugLogger?.json("Entry Nodes", entryNodes);
		log(`Search returned ${entryNodes.length} entry node(s).`);

		let unverifiedNotes: ProposalHit[] = [];
		if (includeUnverifiedKnowledge) {
			log("Querying pending HITL notes for unverified knowledge...");
			unverifiedNotes = await this.proposals.search(retrievalQuery, this.proposalTopK, { scope });
			debugLogger?.json("Unverified HITL Notes", unverifiedNotes);
			log(`Unverified knowledge search returned ${unverifiedNotes.length} pending note(s).`);
		}

		log(nodeIds.length > 0
			? `Expanding graph from entry nodes: ${nodeIds.join(", ")}`
			: "No entry nodes found; using empty graph context.");
		const graph: RetrievedGraph = nodeIds.length > 0
			? await this.graphStore.expandFromNodes(nodeIds, depth, { scope })
			: { nodes: [], relations: [] };
		log(`Expanded graph contains ${graph.nodes.length} node(s) and ${graph.relations.length} relation(s).`);

		const context = formatGraphContext(graph, this.prompts);
		const unverifiedContext = formatUnverifiedKnowledgeContext(unverifiedNotes);
		debugLogger?.section("Graph Context", context);
		if (unverifiedContext) {
			debugLogger?.section("Unverified Knowledge Context", unverifiedContext);
		}

		return { query, retrievalQuery, memoryMessages, entryNodes, graph, context, unverifiedNotes, unverifiedContext, depth, scope };
	}

	async answer({
		query,
		source,
		sessionId,
		memoryMessages = [],
		includeUnverifiedKnowledge = false,
		scope: requestedScope = "",
	}: { query: string; source?: string; sessionId?: string; memoryMessages?: unknown; includeUnverifiedKnowledge?: boolean; scope?: ScopeInput }): Promise<AskAnswer> {
		const startedAt = Date.now();
		const scope = this.scopeFilter(requestedScope);
		const debugLogger = createDebugLogger({ ...this.logging, name: "ask" });
		const log = (message: string): void => logStep(debugLogger, `[ask] ${message}`);

		try {
			log(`Started answer flow${source ? ` from ${source}` : ""}.`);
			log(`Query: ${previewText(query, 180)}`);
			if (sessionId) {
				log(`Session: ${sessionId}`);
			}
			debugLogger.section("Runtime", { source, sessionId, topK: this.topK, proposalTopK: this.proposalTopK, depth: this.depth, includeUnverifiedKnowledge, scope });
			debugLogger.section("User Query", query);

			const retrieved = await this.retrieveContext({ query, memoryMessages, includeUnverifiedKnowledge, scope, debugLogger });
			const answerPrompt = buildAnswerPrompt({
				context: retrieved.context,
				conversation: formatConversationHistory(retrieved.memoryMessages),
				query,
				unverifiedContext: retrieved.unverifiedContext,
			});
			debugLogger.section("Rendered Answer Prompt", answerPrompt);

			if (!this.llmProvider) {
				throw Object.assign(new Error("Ask needs an LLM provider; none is configured."), { status: 501, expose: true });
			}
			log("Sending answer prompt to LLM...");
			const answer = await generateAnswer(this.llmProvider, {
				systemPrompt: this.prompts.answerSystemTemplate
					? buildAnswerSystemPrompt(this.prompts.answerSystemTemplate, loadGraphSchema({ schema: this.prompts.graphSchema }))
					: this.prompts.answerSystem,
				context: retrieved.context,
				query,
				prompt: answerPrompt,
				debugLogger,
			});
			log(`LLM answer received in ${Date.now() - startedAt} ms.`);

			const { entryNodes, graph, context, depth } = retrieved;
			return { answer, entryNodes, graph, context, depth, scope, sessionId };
		} catch (error) {
			log(`Failed after ${Date.now() - startedAt} ms: ${error instanceof Error ? error.message : String(error)}`);
			debugLogger.json("Exception", errorDetails(error));
			throw error;
		} finally {
			if (debugLogger.enabled) {
				logStep(debugLogger, `Ask debug log written to ${debugLogger.path}`);
			}
		}
	}
}

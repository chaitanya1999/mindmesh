import { formatGraphContext } from "./graphContext.ts";
import type { LoggingConfig } from "../contracts/config.ts";
import type { DebugLogger, LlmProvider } from "../contracts/providers.ts";
import type { GraphNode, GraphRelation } from "../contracts/records.ts";
import type { ScopeInput } from "../contracts/scope.ts";
import type { GraphStore, IndexHit, ProposalHit, VectorStore } from "../contracts/stores.ts";
import type { Prompts } from "../prompts/promptRegistry.ts";
import { createDebugLogger } from "../logging/debugLogger.ts";
import { loadGraphSchema } from "../schema/graphSchema.ts";
import { normalizeScopeFilter } from "../contracts/scope.ts";
import { buildAnswerSystemPrompt } from "../prompts/promptRegistry.ts";
import { generateAnswer } from "../llm/llmRequests.ts";
import { proposalDocument } from "../proposals/proposalDocument.ts";
import { ProposalStorage } from "../proposals/proposalStorage.ts";

export interface MemoryMessage {
	role: "user" | "assistant";
	content: string;
}

type RetrievedGraph = { nodes: GraphNode[]; relations: GraphRelation[] };

export interface RetrievedContext {
	query: string;
	retrievalQuery: string;
	memoryMessages: MemoryMessage[];
	entryNodes: IndexHit[];
	graph: RetrievedGraph;
	context: string;
	unverifiedNotes: ProposalHit[];
	unverifiedContext: string;
	depth: number;
	scope: string;
}

export interface AskAnswer {
	answer: string;
	entryNodes: IndexHit[];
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

function buildRetrievalQuery({ query, memoryMessages }: { query: string; memoryMessages: MemoryMessage[] }): string {
	if (!memoryMessages.length) {
		return query;
	}
	
	const conversation = formatConversationHistory(memoryMessages.slice(-6));
	return `Conversation so far:\n${conversation}\n\nCurrent question:\n${query}`;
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

function previewText(value: unknown, maxLength = 180): string {
	const text = String(value ?? "").replace(/\s+/g, " ").trim();
	return text.length > maxLength ? `${text.slice(0, maxLength - 3)}...` : text;
}

function logAsk(debugLogger: DebugLogger, message: string): void {
	console.log(message);
	debugLogger.log(message);
}

function errorDetails(error: unknown): Record<string, unknown> {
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

export class HybridRagService {
	llmProvider: LlmProvider | null;
	graphStore: GraphStore;
	vectorStore: VectorStore;
	proposals: ProposalStorage;
	prompts: Prompts;
	topK: number;
	depth: number;
	logging: LoggingConfig | null;
	memoryEnabled: boolean;
	memoryMaxMessages: number;
	memoryMaxMessageChars: number;

	// topK and depth default to the ingestion context defaults when rag.topK / rag.depth are not configured.
	constructor({
		llmProvider,
		graphStore,
		vectorStore,
		proposals = null,
		prompts,
		topK = 5,
		depth = 1,
		logging = null,
		memoryEnabled = true,
		memoryMaxMessages = 12,
		memoryMaxMessageChars = 2000,
	}: {
		llmProvider: LlmProvider | null;
		graphStore: GraphStore;
		vectorStore: VectorStore;
		// Built from the vector store when not given (tests with fake stores).
		proposals?: ProposalStorage | null;
		prompts: Prompts;
		topK?: number;
		depth?: number;
		logging?: LoggingConfig | null;
		memoryEnabled?: boolean;
		memoryMaxMessages?: number;
		memoryMaxMessageChars?: number;
	}) {
		this.llmProvider = llmProvider;
		this.graphStore = graphStore;
		this.vectorStore = vectorStore;
		this.proposals = proposals ?? new ProposalStorage({ store: vectorStore });
		this.prompts = prompts;
		this.topK = topK;
		this.depth = depth;
		this.logging = logging;
		this.memoryEnabled = memoryEnabled;
		this.memoryMaxMessages = memoryMaxMessages;
		this.memoryMaxMessageChars = memoryMaxMessageChars;
	}

	// Retrieval uses the question plus recent chat memory directly; there is no LLM query rewriting.
	async buildStandaloneRetrievalQuery({ query, conversation, memoryMessages, debugLogger }: { query: string; conversation: string; memoryMessages: MemoryMessage[]; debugLogger: DebugLogger }): Promise<string> {
		const retrievalQuery = buildRetrievalQuery({ query, memoryMessages });
		if (conversation && retrievalQuery !== query) {
			logAsk(debugLogger, "[ask] Using current chat session context directly for retrieval.");
		}
		return retrievalQuery;
	}
	
	// A scope filter value from a request ("" for none); unknown values are a 400 error.
	scopeFilter(scope: ScopeInput): string {
		return normalizeScopeFilter(scope, loadGraphSchema({ schema: this.prompts.graphSchema }));
	}

	// `depth` overrides the configured expansion depth for this call (clamped to 0..4). `scope` leaves out
	// nodes, relations, and proposals scoped only to other values.
	async retrieveContext({
		query,
		memoryMessages: incomingMemoryMessages = [],
		includeUnverifiedKnowledge = false,
		depth: requestedDepth,
		scope: requestedScope = "",
	}: { query: string; memoryMessages?: unknown; includeUnverifiedKnowledge?: boolean; depth?: number; scope?: ScopeInput }): Promise<RetrievedContext> {
		const scope = this.scopeFilter(requestedScope);
		const depth = requestedDepth === undefined ? this.depth : Math.max(0, Math.min(Number(requestedDepth) || 0, 4));
		// Retrieval-only variant of answer(): returns the formatted context plus
		// the metadata needed for it, without invoking any LLM. This is used by
		// external agents (e.g. the MCP server) that perform their own reasoning.
		const memoryMessages = this.memoryEnabled
		? normalizeMemoryMessages(incomingMemoryMessages, {
			maxMessages: this.memoryMaxMessages,
			maxMessageChars: this.memoryMaxMessageChars,
		})
		: [];
		const retrievalQuery = await this.buildStandaloneRetrievalQuery({
			query,
			conversation: formatConversationHistory(memoryMessages),
			memoryMessages,
			debugLogger: createDebugLogger({ ...this.logging, name: "ask" }),
		});
		
		const entryNodes = await this.vectorStore.queryNodes(retrievalQuery, this.topK, { scope });
		const nodeIds = [...new Set(entryNodes.map((node) => node.id).filter(Boolean))];
		
		let unverifiedNotes: ProposalHit[] = [];
		if (includeUnverifiedKnowledge) {
			unverifiedNotes = await this.proposals.search(retrievalQuery, this.topK, { scope });
		}
		
		const graph: RetrievedGraph = nodeIds.length > 0
		? await this.graphStore.expandFromNodes(nodeIds, depth, { scope })
		: { nodes: [], relations: [] };
		
		return {
			query,
			retrievalQuery,
			memoryMessages,
			entryNodes,
			graph,
			context: formatGraphContext(graph, this.prompts),
			unverifiedNotes,
			unverifiedContext: formatUnverifiedKnowledgeContext(unverifiedNotes),
			depth,
			scope,
		};
	}
	
	async answer({
		query,
		source,
		sessionId,
		memoryMessages: incomingMemoryMessages = [],
		includeUnverifiedKnowledge = false,
		scope: requestedScope = "",
	}: { query: string; source?: string; sessionId?: string; memoryMessages?: unknown; includeUnverifiedKnowledge?: boolean; scope?: ScopeInput }): Promise<AskAnswer> {
		const startedAt = Date.now();
		const scope = this.scopeFilter(requestedScope);
		const debugLogger = createDebugLogger({
			...this.logging,
			name: "ask",
		});
		
		try {
			const memoryMessages = this.memoryEnabled
			? normalizeMemoryMessages(incomingMemoryMessages, {
				maxMessages: this.memoryMaxMessages,
				maxMessageChars: this.memoryMaxMessageChars,
			})
			: [];
			const conversation = formatConversationHistory(memoryMessages);
			
			logAsk(debugLogger, `[ask] Started answer flow${source ? ` from ${source}` : ""}.`);
			logAsk(debugLogger, `[ask] Query: ${previewText(query)}`);
			if (sessionId) {
				logAsk(debugLogger, `[ask] Session: ${sessionId}`);
			}
			logAsk(debugLogger, `[ask] Loaded ${memoryMessages.length} browser session message(s).`);
			logAsk(debugLogger, `[ask] Retrieval settings: topK=${this.topK}, depth=${this.depth}, scope=${scope || "none"}`);
			
			debugLogger.section("Runtime", {
				source,
				sessionId,
				topK: this.topK,
				depth: this.depth,
				memoryMessages: memoryMessages.length,
				includeUnverifiedKnowledge,
				scope,
			});
			debugLogger.section("User Query", query);
			if (conversation) {
				debugLogger.section("Current Chat Session Context", conversation);
			}
			
			const retrievalQuery = await this.buildStandaloneRetrievalQuery({
				query,
				conversation,
				memoryMessages,
				debugLogger,
			});
			if (retrievalQuery !== query) {
				debugLogger.section("Retrieval Query", retrievalQuery);
			}
			
			logAsk(debugLogger, "[ask] Querying vector store for entry nodes...");
			const entryNodes = await this.vectorStore.queryNodes(retrievalQuery, this.topK, { scope });
			const nodeIds = [...new Set(entryNodes.map((node) => node.id).filter(Boolean))];
			debugLogger.json("Vector Entry Nodes", entryNodes);
			logAsk(debugLogger, `[ask] Vector search returned ${entryNodes.length} result(s), ${nodeIds.length} unique node id(s).`);
			
			let unverifiedNotes: ProposalHit[] = [];
			if (includeUnverifiedKnowledge) {
				logAsk(debugLogger, "[ask] Querying pending HITL notes for unverified knowledge...");
				unverifiedNotes = await this.proposals.search(retrievalQuery, this.topK, { scope });
				debugLogger.json("Unverified HITL Notes", unverifiedNotes);
				logAsk(debugLogger, `[ask] Unverified knowledge search returned ${unverifiedNotes.length} pending note(s).`);
			}
			
			logAsk(debugLogger, nodeIds.length > 0
				? `[ask] Expanding graph from entry nodes: ${nodeIds.join(", ")}`
				: "[ask] No vector entry nodes found; using empty graph context.");
				const graph: RetrievedGraph = nodeIds.length > 0
				? await this.graphStore.expandFromNodes(nodeIds, this.depth, { scope })
				: { nodes: [], relations: [] };
				debugLogger.json("Expanded Graph Summary", {
					entryNodeIds: nodeIds,
					nodes: graph.nodes.length,
					relations: graph.relations.length,
				});
				logAsk(debugLogger, `[ask] Expanded graph contains ${graph.nodes.length} node(s) and ${graph.relations.length} relation(s).`);
				
				const context = formatGraphContext(graph, this.prompts);
				const unverifiedContext = formatUnverifiedKnowledgeContext(unverifiedNotes);
				const answerPrompt = buildAnswerPrompt({
					context,
					conversation,
					query,
					unverifiedContext,
				});
				debugLogger.section("Graph Context", context);
				if (unverifiedContext) {
					debugLogger.section("Unverified Knowledge Context", unverifiedContext);
				}
				debugLogger.section("Rendered Answer Prompt", answerPrompt);
				
				if (!this.llmProvider) {
					throw Object.assign(new Error("Ask needs an LLM provider; none is configured."), { status: 501, expose: true });
				}
				logAsk(debugLogger, "[ask] Sending answer prompt to LLM...");
				const answer = await generateAnswer(this.llmProvider, {
					systemPrompt: this.prompts.answerSystemTemplate
						? buildAnswerSystemPrompt(this.prompts.answerSystemTemplate, loadGraphSchema({ schema: this.prompts.graphSchema }))
						: this.prompts.answerSystem,
					context,
					query,
					prompt: answerPrompt,
					debugLogger,
				});
				logAsk(debugLogger, `[ask] LLM answer received in ${Date.now() - startedAt} ms.`);
				
				if (debugLogger.enabled) {
					logAsk(debugLogger, `Ask debug log written to ${debugLogger.path}`);
				}
				
				return {
					answer,
					entryNodes,
					graph,
					context,
					depth: this.depth,
					scope,
					sessionId,
				};
			} catch (error) {
				logAsk(debugLogger, `[ask] Failed after ${Date.now() - startedAt} ms: ${error instanceof Error ? error.message : String(error)}`);
				debugLogger.json("Exception", errorDetails(error));
				
				if (debugLogger.enabled) {
					logAsk(debugLogger, `Ask debug log written to ${debugLogger.path}`);
				}
				
				throw error;
			}
		}
	}
	
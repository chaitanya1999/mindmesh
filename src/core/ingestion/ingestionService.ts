import { normalizeGraphPayload } from "./graphPayload.ts";
import { formatGraphRecords, parseGraphExtraction } from "./recordSyntax.ts";
import { normalizeNodeName } from "../graph/graphIdentity.ts";
import type { NormalizedPayload, PayloadNode, PayloadNodeDelete, PayloadRelation, PayloadRelationDelete, RawGraphPayload } from "./graphPayload.ts";
import type { IngestionConfig, LoggingConfig } from "../contracts/config.ts";
import type { DebugLogger, LlmProvider } from "../contracts/providers.ts";
import type { GraphNode, GraphRelation, Proposal } from "../contracts/records.ts";
import type { GraphStore } from "../contracts/stores.ts";
import type { GraphHit, GraphSearch } from "../search/graphSearch.ts";
import type { Prompts } from "../prompts/promptRegistry.ts";
import type { GraphSchema } from "../schema/graphSchema.ts";
import { extractGraph } from "../llm/llmRequests.ts";
import { previewText, toSnakeCase } from "../../shared/text.ts";
import { resolveGraphPayload } from "./graphResolution.ts";
import { createDebugLogger, errorDetails, logStep } from "../logging/debugLogger.ts";
import { buildExtractionPrompt } from "../prompts/promptRegistry.ts";
import { formatExtractionGraphContext } from "../rag/graphContext.ts";
import { loadGraphSchema } from "../schema/graphSchema.ts";
import { formatScope, normalizeScopeFilter } from "../contracts/scope.ts";
import type { ProposalStorage } from "../proposals/proposalStorage.ts";

// Records of pending proposals, each tagged with the proposal it came from.
type Pending<Record> = Record & { hitlNoteId: string };

export interface PendingHitlContext {
	notes: Proposal[];
	graph: { nodes: Pending<PayloadNode>[]; relations: Pending<PayloadRelation>[] };
	nodeDeletes: Pending<PayloadNodeDelete>[];
	relationDeletes: Pending<PayloadRelationDelete>[];
	// The prompt section; "" when nothing is pending.
	context: string;
	warnings: string[];
}

export interface ExistingContext {
	entryNodes: GraphHit[];
	graph: { nodes: GraphNode[]; relations: GraphRelation[] };
	pendingHitl: PendingHitlContext;
	context: string;
}

// What ingestText() hands to the submit function (HitlService.submit()).
export interface PreparedSubmission {
	text: string;
	source?: string;
	userName: string;
	scope: string;
	graphPayload: NormalizedPayload;
	proposalText: string;
	debugLogger: DebugLogger;
	startedAt: number;
}

function emptyPendingHitl(): PendingHitlContext {
	return { notes: [], graph: { nodes: [], relations: [] }, nodeDeletes: [], relationDeletes: [], context: "", warnings: [] };
}

function normalizeIngestionMode(value: unknown): "auto" | "hitl" {
	const mode = String(value || "auto").trim().toLowerCase();
	return mode === "hitl" ? "hitl" : "auto";
}

function compact(value: unknown): string {
	return String(value ?? "").trim();
}

function relationPhrase(relation: unknown): string {
	return String(relation ?? "").replaceAll("_", " ");
}

function pendingRelationKey(sourceName: unknown, relation: unknown, targetName: unknown): string {
	return [
		normalizeNodeName(sourceName),
		toSnakeCase(relation),
		normalizeNodeName(targetName),
	].join("|");
}

function nodeReference(node: GraphNode | undefined, fallbackId: string): string {
	const id = node?.id || fallbackId;
	const label = node?.label || node?.name || id;
	return `[${id}] ${label}`;
}

function sentence(value: unknown): string {
	const text = compact(value);
	if (!text) {
		return "";
	}

	return /[.!?]$/.test(text) ? text : `${text}.`;
}

function addUniqueById<Item extends { id: string }>(targetMap: Map<string, Item>, item: Item): void {
	if (item?.id && !targetMap.has(item.id)) {
		targetMap.set(item.id, item);
	}
}

function pendingNoteLlmResponse(note: Proposal): string {
	return compact(note?.llmResponse);
}

function formatPendingHitlContext({ notes, graph, nodeDeletes, relationDeletes }: Omit<PendingHitlContext, "context" | "warnings">): string {
	const nodes = graph.nodes ?? [];
	const relations = graph.relations ?? [];
	if (nodes.length === 0 && relations.length === 0 && nodeDeletes.length === 0 && relationDeletes.length === 0) {
		return "";
	}

	const noteById = new Map(notes.map((note) => [note.id, note]));
	const nodeById = new Map(nodes.map((node) => [node.id, node]));
	const nodeLines = nodes.map((node) => {
		const note = noteById.get(node.hitlNoteId);
		const details = [
			`name: ${node.name || node.id}`,
			node.type ? `type: ${node.type}` : "",
			formatScope(node.scope) ? `scope: ${formatScope(node.scope)}` : "",
			`pending: ${node.operation || "upsert"}`,
			note?.userName ? `ingested by: ${note.userName}` : "",
		].filter(Boolean);
		const description = compact(node.description);
		return `- ${nodeReference(node, node.id)} (${details.join(", ")}).${description ? ` Detail: ${sentence(description)}` : ""}`;
	});
	const relationLines = relations.map((relation) => {
		const source = nodeById.get(relation.sourceId);
		const target = nodeById.get(relation.targetId);
		const note = noteById.get(relation.hitlNoteId);
		const details = [
			`pending: ${relation.operation || "upsert"}`,
			note?.userName ? `ingested by: ${note.userName}` : "",
		].filter(Boolean);
		const information = compact(relation.information);
		const description = compact(relation.description);
		return [
			`- ${nodeReference(source, relation.sourceId)} ${relationPhrase(relation.relation)} ${nodeReference(target, relation.targetId)} (${details.join(", ")}).`,
			information ? `Extra: ${sentence(information)}` : "",
			description ? `Details: ${sentence(description)}` : "",
		].filter(Boolean).join(" ");
	});
	const nodeDeleteLines = nodeDeletes.map((nodeDelete) =>
		`- [${nodeDelete.id}] ${nodeDelete.name || nodeDelete.id} is pending deletion.`,
	);
	const relationDeleteLines = relationDeletes.map((relationDelete) =>
		`- ${nodeReference(nodeById.get(relationDelete.sourceId), relationDelete.sourceId)} ${relationPhrase(relationDelete.relation)} ${nodeReference(nodeById.get(relationDelete.targetId), relationDelete.targetId)} is pending deletion.`,
	);

	return [
		"Pending HITL context below is not approved yet. Use it only for identity resolution, node reuse, and avoiding duplicate pending nodes or relations.",
		"If new input refers to a pending node, reuse that exact node ID/name. Do not create another node for the same entity just because it is pending approval.",
		"If a pending node must appear as a relationship endpoint in your output, emit NODE_UPDATE for that pending node, never NODE_CREATE.",
		"If a pending relation already captures the same source, target, and relation type, emit RELATION_UPDATE instead of RELATION_CREATE.",
		"",
		"Pending HITL nodes:",
		nodeLines.length > 0 ? nodeLines.join("\n") : "- No pending HITL nodes found.",
		"",
		"Pending HITL facts:",
		relationLines.length > 0 ? relationLines.join("\n") : "- No pending HITL relations found.",
		"",
		"Pending HITL deletions:",
		[...nodeDeleteLines, ...relationDeleteLines].length > 0 ? [...nodeDeleteLines, ...relationDeleteLines].join("\n") : "- No pending HITL deletions found.",
	].join("\n");
}

function reconcileExtractionWithPendingHitl(extractedGraph: RawGraphPayload, pendingHitl: Pick<PendingHitlContext, "graph"> | null | undefined): RawGraphPayload {
	const pendingNodeNames = new Set((pendingHitl?.graph?.nodes ?? [])
		.map((node) => normalizeNodeName(node.name || node.id))
		.filter(Boolean));
	const pendingRelationKeys = new Set((pendingHitl?.graph?.relations ?? [])
		.map((relation) => pendingRelationKey(relation.sourceId, relation.relation, relation.targetId))
		.filter((key) => !key.startsWith("|") && !key.endsWith("|")));

	if (pendingNodeNames.size === 0 && pendingRelationKeys.size === 0) {
		return extractedGraph;
	}

	return {
		...extractedGraph,
		nodes: (extractedGraph.nodes ?? []).map((node) => {
			const name = normalizeNodeName(node.name || node.label || node.id);
			if (pendingNodeNames.has(name) && String(node.operation ?? "").toLowerCase() === "create") {
				return { ...node, operation: "update" };
			}

			return node;
		}),
		relations: (extractedGraph.relations ?? []).map((relation) => {
			const sourceName = relation.sourceName || relation.source || relation.sourceId;
			const targetName = relation.targetName || relation.target || relation.targetId;
			const key = pendingRelationKey(sourceName, relation.relation, targetName);
			if (pendingRelationKeys.has(key) && String(relation.operation ?? "").toLowerCase() === "create") {
				return { ...relation, operation: "update" };
			}

			return relation;
		}),
	};
}

// The `topK` pending proposals that fit the text best, plus the `recent` newest ones whatever their topic, so what was
// submitted a moment ago is not proposed again.
async function retrievePendingHitlNotes(proposals: ProposalStorage, text: string, { topK, recent, excludeNoteIds = [] }: { topK: number; recent: number; excludeNoteIds?: string[] }): Promise<Proposal[]> {
	const excluded = new Set(excludeNoteIds);
	const byId = new Map<string, Proposal>();
	for (const note of await proposals.search(text, topK)) {
		if (note?.id) {
			byId.set(note.id, note);
		}
	}

	// A list limit of 0 would mean "all".
	const newest = recent > 0 ? await proposals.listNotes({ status: "pending", limit: recent, order: "newest" }) : [];
	for (const note of newest) {
		if (note?.id && !byId.has(note.id)) {
			byId.set(note.id, note);
		}
	}

	return [...byId.values()].filter((note) => !excluded.has(note.id));
}

export class IngestionService {
	llmProvider: LlmProvider | null;
	graphStore: GraphStore;
	graphSearch: GraphSearch;
	proposals: ProposalStorage;
	prompts: Prompts;
	logging: LoggingConfig | null;
	ingestion: { mode: "auto" | "hitl"; hitlDefaultUserName: string; contextEnabled: boolean; contextTopK: number; contextProposalTopK: number; contextRecentProposals: number; contextDepth: number };

	constructor({ llmProvider, graphStore, graphSearch, proposals, prompts, logging = null, ingestion = {} }: {
		llmProvider: LlmProvider | null;
		graphStore: GraphStore;
		graphSearch: GraphSearch;
		proposals: ProposalStorage;
		prompts: Prompts;
		logging?: LoggingConfig | null;
		ingestion?: IngestionConfig;
	}) {
		this.llmProvider = llmProvider;
		this.graphStore = graphStore;
		this.graphSearch = graphSearch;
		this.proposals = proposals;
		this.prompts = prompts;
		this.logging = logging;
		this.ingestion = {
			mode: normalizeIngestionMode(ingestion.mode),
			hitlDefaultUserName: ingestion.hitlDefaultUserName || "web-user",
			contextEnabled: ingestion.contextEnabled ?? true,
			contextTopK: ingestion.contextTopK ?? 25,
			contextProposalTopK: ingestion.contextProposalTopK ?? 5,
			contextRecentProposals: ingestion.contextRecentProposals ?? 10,
			contextDepth: ingestion.contextDepth ?? 1,
		};
	}

	async retrievePendingHitlContext({ text, graphSchema, excludeNoteIds = [] }: { text: string; graphSchema: GraphSchema; excludeNoteIds?: string[] }): Promise<PendingHitlContext> {
		const notes = await retrievePendingHitlNotes(this.proposals, text, {
			topK: this.ingestion.contextProposalTopK,
			recent: this.ingestion.contextRecentProposals,
			excludeNoteIds,
		});
		if (notes.length === 0) {
			return emptyPendingHitl();
		}
		const nodeMap = new Map<string, Pending<PayloadNode>>();
		const relationMap = new Map<string, Pending<PayloadRelation>>();
		const nodeDeleteMap = new Map<string, Pending<PayloadNodeDelete>>();
		const relationDeleteMap = new Map<string, Pending<PayloadRelationDelete>>();
		const warnings: string[] = [];

		for (const note of notes) {
			const llmResponse = pendingNoteLlmResponse(note);
			if (!llmResponse) {
				continue;
			}

			try {
				const extractedGraph = parseGraphExtraction(llmResponse);
				const graphPayload = normalizeGraphPayload(extractedGraph, {
					schema: graphSchema,
				});

				for (const node of graphPayload.nodes) {
					addUniqueById(nodeMap, {
						...node,
						hitlNoteId: note.id,
					});
				}
				for (const relation of graphPayload.relations) {
					addUniqueById(relationMap, {
						...relation,
						hitlNoteId: note.id,
					});
				}
				for (const nodeDelete of graphPayload.nodeDeletes) {
					addUniqueById(nodeDeleteMap, {
						...nodeDelete,
						hitlNoteId: note.id,
					});
				}
				for (const relationDelete of graphPayload.relationDeletes) {
					addUniqueById(relationDeleteMap, {
						...relationDelete,
						hitlNoteId: note.id,
					});
				}
			} catch (error) {
				warnings.push(`Skipped pending HITL note ${note.id}: ${error instanceof Error ? error.message : String(error)}`);
			}
		}

		const graph = {
			nodes: [...nodeMap.values()],
			relations: [...relationMap.values()],
		};
		const nodeDeletes = [...nodeDeleteMap.values()];
		const relationDeletes = [...relationDeleteMap.values()];

		return {
			notes,
			graph,
			nodeDeletes,
			relationDeletes,
			context: formatPendingHitlContext({ notes, graph, nodeDeletes, relationDeletes }),
			warnings,
		};
	}

	// excludeNoteIds keeps a regenerated HITL note from treating its own previous proposal as pending context.
	// Not filtered by the ingest scope: the model sees every unit's nodes (each labelled with its scope), so it
	// can tell a unit's own node from another unit's and link to the right one.
	async retrieveExistingContext({ text, graphSchema, excludeNoteIds = [] }: { text: string; graphSchema: GraphSchema; excludeNoteIds?: string[] }): Promise<ExistingContext> {
		if (!this.ingestion.contextEnabled) {
			return {
				entryNodes: [],
				graph: { nodes: [], relations: [] },
				pendingHitl: emptyPendingHitl(),
				context: "Existing graph context retrieval is disabled.",
			};
		}

		const entryNodes = await this.graphSearch.searchNodes(text, this.ingestion.contextTopK);
		const nodeIds = [...new Set(entryNodes.map((node) => node.id).filter(Boolean))];
		const graph: ExistingContext["graph"] = nodeIds.length > 0
			? await this.graphStore.expandFromNodes(nodeIds, this.ingestion.contextDepth)
			: { nodes: [], relations: [] };
		const pendingHitl = await this.retrievePendingHitlContext({ text, graphSchema, excludeNoteIds });
		const contextParts = [formatExtractionGraphContext(graph)];
		if (pendingHitl.context) {
			contextParts.push(pendingHitl.context);
		}

		return {
			entryNodes,
			graph,
			pendingHitl,
			context: contextParts.join("\n\n"),
		};
	}

	async extractGraphWithRawResponse({ text, extractionPrompt, debugLogger }: { text: string; extractionPrompt: string; debugLogger?: DebugLogger | null }): Promise<{ extractedGraph: RawGraphPayload; rawResponse: string }> {
		if (!this.llmProvider) {
			throw Object.assign(new Error("Extraction needs an LLM provider; none is configured."), { status: 501, expose: true });
		}
		const { graph, rawResponse } = await extractGraph(this.llmProvider, {
			text,
			systemPrompt: extractionPrompt,
			prompt: "",
			debugLogger,
		});
		return { extractedGraph: graph, rawResponse };
	}

	// Reconciles an extraction with pending HITL proposals, normalizes it, and checks it against the graph.
	// Used for text ingestion, regeneration, and records an agent extracted (MCP). `proposalText` is the
	// model's exact output unless one of these steps changed the records. `scope` is the ingest scope; the graph
	// check flags records that touch existing nodes scoped outside it.
	async prepareExtraction({ extractedGraph, rawResponse, pendingHitl, graphSchema, scope = "" }: {
		extractedGraph: RawGraphPayload;
		rawResponse?: string;
		pendingHitl?: Pick<PendingHitlContext, "graph"> | null;
		graphSchema: GraphSchema;
		scope?: string;
	}): Promise<{ graphPayload: NormalizedPayload; proposalText: string; reconciledGraph: RawGraphPayload }> {
		const reconciledGraph = reconcileExtractionWithPendingHitl(extractedGraph, pendingHitl);
		const { graphPayload, changed } = await resolveGraphPayload(
			normalizeGraphPayload(reconciledGraph, { schema: graphSchema }),
			this.graphStore,
			{ scope },
		);
		const proposalText = rawResponse && reconciledGraph === extractedGraph && !changed && !graphPayload.scopeDropped
			? rawResponse
			: formatGraphRecords(graphPayload);

		return { graphPayload, proposalText, reconciledGraph };
	}

	// Same extraction prompt as ingestion, plus the reviewer revision section; the note itself is
	// excluded from pending context so it does not compete with its own previous proposal.
	// The proposal keeps the scope it was ingested with.
	async buildHitlRegenerationPrompt({ note, reviewerNotes, previousProposal }: { note: Proposal; reviewerNotes?: string; previousProposal?: string }): Promise<{ graphSchema: GraphSchema; existingContext: ExistingContext; extractionPrompt: string }> {
		const graphSchema = loadGraphSchema({ schema: this.prompts.graphSchema });
		const scope = note.scope || "";
		const existingContext = await this.retrieveExistingContext({
			text: note.userInput,
			graphSchema,
			excludeNoteIds: [note.id],
		});
		const extractionPrompt = buildExtractionPrompt(this.prompts.extractionSystemTemplate, {
			graphSchema,
			existingGraphContext: existingContext.context,
			userInput: note.userInput,
			scope,
			reviewerRevision: { reviewerNotes, previousProposal },
		});

		return { graphSchema, existingContext, extractionPrompt };
	}

	// Extracts graph records from text. `submit` (HitlService.submit) decides whether to apply them or store
	// a HITL proposal; it runs inside this flow so its steps and errors land in the same debug log.
	// `scope`: the scope picked for this input ("bu:roofing;module:warranty", at most one value per dimension, or empty).
	async ingestText<Result>({ text, source, userName, scope: requestedScope = "", submit }: {
		text: string;
		source?: string;
		userName?: string;
		scope?: string;
		submit: (prepared: PreparedSubmission) => Promise<Result>;
	}): Promise<Result> {
		if (typeof submit !== "function") {
			throw new Error("ingestText() needs a submit function; use HitlService.ingestText().");
		}
		const startedAt = Date.now();
		const debugLogger = createDebugLogger({
			...this.logging,
			name: "ingest",
		});

		try {
			logStep(debugLogger, `[ingest] Started ingestion flow${source ? ` from ${source}` : ""}.`);
			logStep(debugLogger, `[ingest] Input preview: ${previewText(text, 180)}`);
			logStep(
				debugLogger,
				`[ingest] Context settings: enabled=${this.ingestion.contextEnabled}, topK=${this.ingestion.contextTopK}, depth=${this.ingestion.contextDepth}, proposals=${this.ingestion.contextProposalTopK} found + ${this.ingestion.contextRecentProposals} newest`,
			);

			logStep(debugLogger, "[ingest] Loading graph schema...");
			const graphSchema = loadGraphSchema({ schema: this.prompts.graphSchema });
			logStep(debugLogger, `[ingest] Graph schema loaded from ${graphSchema.path}.`);
			const scope = normalizeScopeFilter(requestedScope, graphSchema);
			logStep(debugLogger, `[ingest] Scope: ${scope || "none"}`);

			logStep(debugLogger, this.ingestion.contextEnabled
				? "[ingest] Retrieving existing graph context..."
				: "[ingest] Existing graph context retrieval is disabled.");
			const existingContext = await this.retrieveExistingContext({ text, graphSchema });
			logStep(
				debugLogger,
				`[ingest] Retrieved ${existingContext.entryNodes.length} context entry node(s); expanded graph has ${existingContext.graph.nodes.length} node(s) and ${existingContext.graph.relations.length} relation(s); pending HITL context has ${existingContext.pendingHitl.graph.nodes.length} node(s) and ${existingContext.pendingHitl.graph.relations.length} relation(s).`,
			);

			logStep(debugLogger, "[ingest] Rendering extraction prompt...");
			const extractionPrompt = buildExtractionPrompt(this.prompts.extractionSystemTemplate, {
				graphSchema,
				existingGraphContext: existingContext.context,
				userInput: text,
				scope,
			});

			debugLogger.section("Runtime", {
				source,
				scope,
				userName: userName || this.ingestion.hitlDefaultUserName,
				ingestionMode: this.ingestion.mode,
				schemaPath: graphSchema.path,
				ingestContextEnabled: this.ingestion.contextEnabled,
				ingestContextTopK: this.ingestion.contextTopK,
				ingestContextProposalTopK: this.ingestion.contextProposalTopK,
				ingestContextRecentProposals: this.ingestion.contextRecentProposals,
				ingestContextDepth: this.ingestion.contextDepth,
			});
			debugLogger.json("Retrieved Ingestion Context", {
				entryNodes: existingContext.entryNodes,
				nodes: existingContext.graph.nodes.length,
				relations: existingContext.graph.relations.length,
				pendingHitlNotes: existingContext.pendingHitl.notes.length,
				pendingHitlNodes: existingContext.pendingHitl.graph.nodes.length,
				pendingHitlRelations: existingContext.pendingHitl.graph.relations.length,
				pendingHitlNodeDeletes: existingContext.pendingHitl.nodeDeletes.length,
				pendingHitlRelationDeletes: existingContext.pendingHitl.relationDeletes.length,
				pendingHitlWarnings: existingContext.pendingHitl.warnings,
			});
			debugLogger.section("Existing Graph Context", existingContext.context);
			debugLogger.section("Rendered Extraction Prompt", extractionPrompt);

			logStep(debugLogger, "[ingest] Sending extraction prompt to LLM...");
			const { extractedGraph: rawExtractedGraph, rawResponse } = await this.extractGraphWithRawResponse({
				text,
				debugLogger,
				extractionPrompt,
			});
			logStep(debugLogger, "[ingest] Normalizing graph payload...");
			const { graphPayload, proposalText, reconciledGraph: extractedGraph } = await this.prepareExtraction({
				extractedGraph: rawExtractedGraph,
				rawResponse,
				pendingHitl: existingContext.pendingHitl,
				graphSchema,
				scope,
			});
			debugLogger.json("Parsed Extraction Payload", extractedGraph);
			logStep(
				debugLogger,
				`[ingest] LLM extraction parsed ${extractedGraph.nodes?.length ?? 0} node upsert record(s), ${extractedGraph.relations?.length ?? 0} relation upsert record(s), ${extractedGraph.nodeDeletes?.length ?? 0} node delete record(s), and ${extractedGraph.relationDeletes?.length ?? 0} relation delete record(s).`,
			);

			debugLogger.json("Normalized Graph Payload", graphPayload);
			logStep(
				debugLogger,
				`[ingest] Normalized payload has ${graphPayload.nodes.length} node upsert(s), ${graphPayload.relations.length} relation upsert(s), ${graphPayload.nodeDeletes.length} node delete(s), ${graphPayload.relationDeletes.length} relation delete(s), and ${graphPayload.schemaWarnings.length} schema warning(s).`,
			);

			const result = await submit({
				text,
				source,
				userName: userName || this.ingestion.hitlDefaultUserName,
				scope,
				graphPayload,
				proposalText,
				debugLogger,
				startedAt,
			});

			if (debugLogger.enabled) {
				logStep(debugLogger, `Ingest debug log written to ${debugLogger.path}`);
			}

			return result;
		} catch (error) {
			logStep(debugLogger, `[ingest] Failed after ${Date.now() - startedAt} ms: ${error instanceof Error ? error.message : String(error)}`);
			const details = errorDetails(error);
			debugLogger.json("Ingestion Error", details);
			debugLogger.json("Exception", details);

			if (debugLogger.enabled) {
				logStep(debugLogger, `Ingest debug log written to ${debugLogger.path}`);
			}

			throw error;
		}
	}
}

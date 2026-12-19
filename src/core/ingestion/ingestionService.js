import { formatGraphRecords, normalizeGraphPayload, parseGraphExtraction } from "./graphPayload.js";
import { toSnakeCase } from "../../shared/text.js";
import { resolveGraphPayload } from "./graphResolution.js";
import { createDebugLogger, errorDetails, logStep } from "../logging/debugLogger.js";
import { buildExtractionPrompt } from "../prompts/promptRegistry.js";
import { formatExtractionGraphContext } from "../rag/graphContext.js";
import { loadGraphSchema } from "../schema/graphSchema.js";
import { formatScope, normalizeScopeFilter } from "../contracts/scope.ts";

function previewText(value, maxLength = 180) {
	const text = String(value ?? "").replace(/\s+/g, " ").trim();
	return text.length > maxLength ? `${text.slice(0, maxLength - 3)}...` : text;
}

function normalizeIngestionMode(value) {
	const mode = String(value || "auto").trim().toLowerCase();
	return mode === "hitl" ? "hitl" : "auto";
}

function compact(value) {
	return String(value ?? "").trim();
}

function relationPhrase(relation) {
	return String(relation ?? "").replaceAll("_", " ");
}

function graphNameFromId(value) {
	return String(value ?? "").replace(/^node:/i, "");
}

function normalizeGraphName(value) {
	return toSnakeCase(graphNameFromId(value));
}

function pendingRelationKey(sourceName, relation, targetName) {
	return [
		normalizeGraphName(sourceName),
		toSnakeCase(relation),
		normalizeGraphName(targetName),
	].join("|");
}

function nodeReference(node, fallbackId) {
	const id = node?.id || fallbackId;
	const label = node?.label || node?.name || id;
	return `[${id}] ${label}`;
}

function sentence(value) {
	const text = compact(value);
	if (!text) {
		return "";
	}

	return /[.!?]$/.test(text) ? text : `${text}.`;
}

function addUniqueById(targetMap, item) {
	if (item?.id && !targetMap.has(item.id)) {
		targetMap.set(item.id, item);
	}
}

function pendingNoteLlmResponse(note) {
	return compact(note?.llmResponse)
		|| String(note?.document ?? "").split("LLM proposed graph mutations:").slice(1).join("LLM proposed graph mutations:").trim();
}

function formatPendingHitlContext({ notes = [], graph = { nodes: [], relations: [] }, nodeDeletes = [], relationDeletes = [] }) {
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

function reconcileExtractionWithPendingHitl(extractedGraph, pendingHitl) {
	const pendingNodeNames = new Set((pendingHitl?.graph?.nodes ?? [])
		.map((node) => normalizeGraphName(node.name || node.id))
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
			const name = normalizeGraphName(node.name || node.label || node.id);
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

async function retrievePendingHitlNotes(vectorStore, text, topK, excludeNoteIds = []) {
	const excluded = new Set(excludeNoteIds);
	const byId = new Map();
	if (typeof vectorStore.queryHitlNotes === "function") {
		for (const note of await vectorStore.queryHitlNotes(text, topK)) {
			if (note?.id) {
				byId.set(note.id, note);
			}
		}
	}

	if (typeof vectorStore.listHitlNotes === "function") {
		const recentLimit = Math.max(topK * 5, 20);
		for (const note of await vectorStore.listHitlNotes({ status: "pending", limit: recentLimit, order: "newest" })) {
			if (note?.id && !byId.has(note.id)) {
				byId.set(note.id, note);
			}
		}
	}

	return [...byId.values()].filter((note) => !excluded.has(note.id));
}

export class IngestionService {
	constructor({ llmProvider, graphStore, vectorStore, prompts, logging = null, ingestion = {} }) {
		this.llmProvider = llmProvider;
		this.graphStore = graphStore;
		this.vectorStore = vectorStore;
		this.prompts = prompts;
		this.logging = logging;
		this.ingestion = {
			mode: normalizeIngestionMode(ingestion.mode),
			hitlDefaultUserName: ingestion.hitlDefaultUserName || "web-user",
			contextEnabled: ingestion.contextEnabled ?? true,
			contextTopK: ingestion.contextTopK ?? 5,
			contextDepth: ingestion.contextDepth ?? 1,
		};
	}

	async retrievePendingHitlContext({ text, graphSchema, excludeNoteIds = [] }) {
		if (typeof this.vectorStore.queryHitlNotes !== "function" && typeof this.vectorStore.listHitlNotes !== "function") {
			return {
				notes: [],
				graph: { nodes: [], relations: [] },
				nodeDeletes: [],
				relationDeletes: [],
				context: "",
				warnings: [],
			};
		}

		const notes = await retrievePendingHitlNotes(this.vectorStore, text, this.ingestion.contextTopK, excludeNoteIds);
		const nodeMap = new Map();
		const relationMap = new Map();
		const nodeDeleteMap = new Map();
		const relationDeleteMap = new Map();
		const warnings = [];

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
				warnings.push(`Skipped pending HITL note ${note.id}: ${error.message}`);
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
	async retrieveExistingContext({ text, graphSchema, excludeNoteIds = [] }) {
		if (!this.ingestion.contextEnabled) {
			return {
				entryNodes: [],
				graph: { nodes: [], relations: [] },
				pendingHitl: {
					notes: [],
					graph: { nodes: [], relations: [] },
					nodeDeletes: [],
					relationDeletes: [],
					context: "",
					warnings: [],
				},
				context: "Existing graph context retrieval is disabled.",
			};
		}

		const entryNodes = await this.vectorStore.queryNodes(text, this.ingestion.contextTopK);
		const nodeIds = [...new Set(entryNodes.map((node) => node.id).filter(Boolean))];
		const graph = nodeIds.length > 0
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

	async extractGraphWithRawResponse({ text, extractionPrompt, debugLogger }) {
		if (typeof this.llmProvider.extractGraphWithRawResponse === "function") {
			const result = await this.llmProvider.extractGraphWithRawResponse({
				text,
				systemPrompt: extractionPrompt,
				prompt: "",
				debugLogger,
			});

			return {
				extractedGraph: result.graph,
				rawResponse: result.rawResponse ?? "",
			};
		}

		const extractedGraph = await this.llmProvider.extractGraph({
			text,
			systemPrompt: extractionPrompt,
			prompt: "",
			debugLogger,
		});

		return {
			extractedGraph,
			rawResponse: "",
		};
	}

	// Reconciles an extraction with pending HITL proposals, normalizes it, and checks it against the graph.
	// Used for text ingestion, regeneration, and records an agent extracted (MCP). `proposalText` is the
	// model's exact output unless one of these steps changed the records. `scope` is the ingest scope; the graph
	// check flags records that touch existing nodes scoped outside it.
	async prepareExtraction({ extractedGraph, rawResponse, pendingHitl, graphSchema, scope = "" }) {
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
	async buildHitlRegenerationPrompt({ note, reviewerNotes, previousProposal }) {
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
	async ingestText({ text, source, userName, scope: requestedScope = "", submit }) {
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
			logStep(debugLogger, `[ingest] Input preview: ${previewText(text)}`);
			logStep(
				debugLogger,
				`[ingest] Context settings: enabled=${this.ingestion.contextEnabled}, topK=${this.ingestion.contextTopK}, depth=${this.ingestion.contextDepth}`,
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
			logStep(debugLogger, `[ingest] Failed after ${Date.now() - startedAt} ms: ${error?.message ?? String(error)}`);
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

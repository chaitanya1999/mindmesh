import crypto from "node:crypto";
import { httpError } from "../../shared/httpError.ts";
import type { LoggingConfig } from "../contracts/config.ts";
import type { DebugLogger } from "../contracts/providers.ts";
import type { GraphRelation, Proposal, SchemaViolation } from "../contracts/records.ts";
import { normalizeScopeFilter, scopeDimensions, scopeEnabled, scopeProblems } from "../contracts/scope.ts";
import type { ScopeInput, ScopeKind } from "../contracts/scope.ts";
import type { GraphStore, ProposalReceipt, VectorStore } from "../contracts/stores.ts";
import { graphNameFromId } from "../graph/graphIdentity.ts";
import { GraphWriteService } from "../graph/graphWriteService.ts";
import type { AppliedGraph } from "../graph/graphWriteService.ts";
import { normalizeGraphPayload } from "../ingestion/graphPayload.ts";
import type { NormalizedPayload, RawGraphPayload } from "../ingestion/graphPayload.ts";
import { resolveGraphPayload } from "../ingestion/graphResolution.ts";
import type { ExistingContext, IngestionService } from "../ingestion/ingestionService.ts";
import { formatGraphRecords, parseGraphExtraction } from "../ingestion/recordSyntax.ts";
import { countReviewSignals, reviewReasons } from "../ingestion/reviewSignals.ts";
import { createDebugLogger, errorDetails, logStep } from "../logging/debugLogger.ts";
import { buildApprovalSchema, loadGraphSchema, mergeSchemaTypes } from "../schema/graphSchema.ts";
import type { GraphSchema, SchemaSource } from "../schema/graphSchema.ts";
import { normalizeManualNode, normalizeManualRelation, requireString, requireUserName } from "./manualRecords.ts";
import type { FormRecords, RecordFormFields } from "./manualRecords.ts";
import { buildTriplets, mergeHitlPayloadIntoGraph } from "./proposalPreview.ts";
import type { PreviewGraph } from "./proposalPreview.ts";
import { changesTouchingNode, countSchemaSuggestions, matchesProposalFilter, nodeFields, proposalRecords, relationFields } from "./proposalViews.ts";
import type { ProposalFilter, ProposalListItem, ProposalRecords, ProposalSummary } from "./proposalViews.ts";

// Human-in-the-loop: decides whether a change may enter the graph, and keeps the proposals for the ones that
// need a reviewer. Owns the proposal lifecycle (submit, list, preview, reviewer notes, regenerate, approve,
// reject) and direct reviewer edits. Writing itself goes through GraphWriteService.
//
// Proposals are stored as pipe-delimited records (the extraction format) in the vector store's HITL
// collection; reads return both that text (`llmResponse`) and the parsed records (`records`).

const PREVIEW_NOTE_LIMIT = 500;

function createHitlNoteId(): string {
	return `hitl:${Date.now().toString(36)}:${crypto.randomBytes(6).toString("hex")}`;
}

function recordCount(graph: RawGraphPayload): number {
	return (graph.nodes?.length ?? 0)
		+ (graph.relations?.length ?? 0)
		+ (graph.nodeDeletes?.length ?? 0)
		+ (graph.relationDeletes?.length ?? 0)
		+ (graph.schemaSuggestions?.nodeTypes?.length ?? 0)
		+ (graph.schemaSuggestions?.relationshipTypes?.length ?? 0);
}

function schemaViolationError(graphPayload: { schemaViolations?: SchemaViolation[] }): Error & { status: number; schemaViolations: SchemaViolation[] } {
	const messages = (graphPayload.schemaViolations ?? []).map((violation) => violation.message);
	return Object.assign(httpError(`Schema validation failed: ${messages.join("; ")}`, 400), { schemaViolations: graphPayload.schemaViolations ?? [] });
}

// What submit() returns when the records go to review instead of the graph.
export interface PendingProposal extends ProposalRecords {
	status: "pending_hitl";
	applied: false;
	hitlNote: ProposalReceipt;
	deletedNodeIds: string[];
	deletedRelationIds: string[];
	reviewReasons: string[];
}

export class HitlService {
	ingestionService: IngestionService;
	graphStore: GraphStore;
	vectorStore: VectorStore;
	graphWriter: GraphWriteService;
	schemaConfig: SchemaSource;
	logging: LoggingConfig | null;

	// `schemaConfig` locates the schema file (a config with `schema.path`, or `{ schema: { path } }`).
	constructor({ ingestionService, graphStore, vectorStore, graphWriter = null, schemaConfig, logging = null }: {
		ingestionService: IngestionService;
		graphStore: GraphStore;
		vectorStore: VectorStore;
		graphWriter?: GraphWriteService | null;
		schemaConfig: SchemaSource;
		logging?: LoggingConfig | null;
	}) {
		this.ingestionService = ingestionService;
		this.graphStore = graphStore;
		this.vectorStore = vectorStore;
		this.graphWriter = graphWriter ?? new GraphWriteService({ graphStore, vectorStore });
		this.schemaConfig = schemaConfig;
		this.logging = logging;
	}

	get mode(): "auto" | "hitl" {
		return this.ingestionService.ingestion.mode;
	}

	get defaultUserName(): string {
		return this.ingestionService.ingestion.hitlDefaultUserName;
	}

	currentSchema(): GraphSchema {
		return loadGraphSchema(this.schemaConfig);
	}

	requireProposalStore(): void {
		if (
			typeof this.vectorStore.listHitlNotes !== "function"
			|| typeof this.vectorStore.getHitlNote !== "function"
			|| typeof this.vectorStore.deleteHitlNotes !== "function"
		) {
			throw httpError("The configured vector store does not support HITL notes.", 501);
		}
	}

	requireDirectEditSupport(): void {
		if (
			typeof this.graphStore.upsertNode !== "function"
			|| typeof this.graphStore.deleteNode !== "function"
			|| typeof this.graphStore.upsertRelation !== "function"
			|| typeof this.graphStore.deleteRelation !== "function"
		) {
			throw httpError("The configured graph store does not support direct HITL CRUD.", 501);
		}
	}

	// Form edits: an invalid scope is the user's typo, not something a reviewer could approve, so it is a 400.
	requireValidScope<Item extends { scope: ScopeInput }>(record: Item, kind: ScopeKind): Item {
		const schema = this.currentSchema();
		const problems = scopeProblems(record.scope, scopeDimensions(schema, kind));
		if (problems.length > 0) {
			throw httpError(`Invalid scope: ${problems.join("; ")}.`, 400);
		}
		return record;
	}

	// Parses proposal text and normalizes it against the current schema (graph-blind; see resolveGraphPayload).
	parseRecords(llmResponse: string): { graphSchema: GraphSchema; graphPayload: NormalizedPayload } {
		try {
			const graphSchema = this.currentSchema();
			const graphPayload = normalizeGraphPayload(parseGraphExtraction(llmResponse), { schema: graphSchema });
			return { graphSchema, graphPayload };
		} catch (error) {
			throw Object.assign(error instanceof Error ? error : new Error(String(error)), { status: 400 });
		}
	}

	// Card fields for the review list. Signal counts come from the current text, so edits are reflected.
	noteSummary(note: Proposal): { summary: ProposalSummary; records: ProposalRecords | null } {
		let reviewSignals = {
			ambiguityCount: Number(note.ambiguityCount ?? note.metadata?.ambiguityCount ?? 0),
			contradictionCount: Number(note.contradictionCount ?? note.metadata?.contradictionCount ?? 0),
		};
		let records: ProposalRecords | null = null;
		if (note.llmResponse) {
			try {
				const { graphPayload } = this.parseRecords(note.llmResponse);
				reviewSignals = countReviewSignals(graphPayload);
				records = proposalRecords(graphPayload);
			} catch {
				// keep the stored counts
			}
		}

		return {
			summary: {
				id: note.id,
				status: note.status,
				userName: note.userName,
				ingestedBy: note.userName,
				source: note.source,
				scope: note.scope || "",
				createdAt: note.createdAt,
				inputPreview: note.inputPreview,
				llmPreview: note.llmPreview,
				nodeCount: note.nodeCount,
				relationCount: note.relationCount,
				nodeDeleteCount: note.nodeDeleteCount,
				relationDeleteCount: note.relationDeleteCount,
				schemaSuggestionCount: note.schemaSuggestionCount,
				ambiguityCount: reviewSignals.ambiguityCount,
				contradictionCount: reviewSignals.contradictionCount,
				reviewerNotes: note.reviewerNotes ?? "",
				regenerated: Boolean(note.regenerated),
				regeneratedBy: note.regeneratedBy ?? "",
				regeneratedAt: note.regeneratedAt ?? "",
				regenerationOrigin: note.regenerationOrigin ?? "",
			},
			records,
		};
	}

	noteDetail(note: Proposal) {
		const { summary, records } = this.noteSummary(note);
		return {
			...summary,
			userInput: note.userInput,
			prompt: note.userInput,
			llmResponse: note.llmResponse,
			records,
		};
	}

	// ---------------------------------------------------------------------------------------------------
	// Reading proposals
	// ---------------------------------------------------------------------------------------------------

	async getProposal(noteId: string): Promise<Proposal> {
		this.requireProposalStore();
		const note = await this.vectorStore.getHitlNote(noteId);
		if (!note) {
			throw httpError(`HITL note not found: ${noteId}`, 404);
		}

		return note;
	}

	// Accepts a full note id ("hitl:muzxnk3c:d964dbbae577") or a short reference such as "#d964db".
	async resolveRef(reference: unknown): Promise<string> {
		const value = String(reference ?? "").trim();
		if (value.startsWith("hitl:")) {
			return value;
		}

		const suffix = value.replace(/^#/, "").toLowerCase();
		if (suffix.length < 4) {
			throw httpError("A HITL reference needs at least 4 characters, for example #d964db.", 400);
		}

		const notes = await this.vectorStore.listHitlNotes({ status: "pending", limit: 0 });
		const matches = notes.filter((note) => (String(note.id).split(":").pop() ?? "").startsWith(suffix));
		const [match] = matches;
		if (matches.length !== 1 || !match) {
			throw httpError(matches.length === 0
				? `No pending HITL proposal matches "${value}".`
				: `"${value}" matches ${matches.length} pending HITL proposals; use more characters or the full id.`, 400);
		}

		return match.id;
	}

	listItem(note: Proposal): ProposalListItem {
		const { summary, records } = this.noteSummary(note);
		return { ...summary, llmResponse: note.llmResponse, records };
	}

	// Oldest first. llmResponse lets the review list show per-operation counts parsed exactly like the detail view.
	// Filters (signal, operation, author, source) apply to every pending proposal before the page is cut.
	async listProposals({ limit, filter: requestedFilter = {} }: { limit: number; filter?: ProposalFilter }): Promise<{ notes: ProposalListItem[]; total: number }> {
		this.requireProposalStore();
		const filter: ProposalFilter = { ...requestedFilter, scope: normalizeScopeFilter(requestedFilter.scope, this.currentSchema()) };
		if (!Object.values(filter).some(Boolean)) {
			const { notes, total } = await this.vectorStore.listHitlNotePage({ status: "pending", limit });
			return { notes: notes.map((note) => this.listItem(note)), total };
		}

		const all = await this.vectorStore.listHitlNotes({ status: "pending", limit: 0 });
		const matching = all.map((note) => this.listItem(note)).filter((item) => matchesProposalFilter(item, filter));
		return { notes: matching.slice(0, limit), total: matching.length };
	}

	// Admin maintenance -----------------------------------------------------------------------------------

	// Every pending proposal with its stored fields, for the admin backup (proposals cannot be rebuilt).
	async exportProposals(): Promise<Proposal[]> {
		this.requireProposalStore();
		const notes = await this.vectorStore.listHitlNotes({ status: "pending", limit: 0 });
		return notes.map((note) => ({
			id: note.id,
			status: note.status,
			userName: note.userName,
			source: note.source,
			scope: note.scope || "",
			createdAt: note.createdAt,
			userInput: note.userInput,
			llmResponse: note.llmResponse,
			reviewerNotes: note.reviewerNotes,
			regenerated: note.regenerated,
			regeneratedBy: note.regeneratedBy,
			regeneratedAt: note.regeneratedAt,
			regenerationOrigin: note.regenerationOrigin,
		}));
	}

	// Admin restore: writes backed-up proposals with their ids, authors and review history. The list counts are
	// recomputed from the text against the current (restored) schema; text that no longer parses keeps zeros.
	async importProposals(proposals: Proposal[] = []): Promise<{ restoredProposals: number }> {
		if (typeof this.vectorStore.upsertHitlNote !== "function") {
			throw new Error("The configured vector store does not support HITL notes.");
		}
		for (const proposal of proposals) {
			let counts: Partial<Proposal> = {};
			try {
				const { graphPayload } = this.parseRecords(proposal.llmResponse);
				const reviewSignals = countReviewSignals(graphPayload);
				counts = {
					nodeCount: graphPayload.nodes.length,
					relationCount: graphPayload.relations.length,
					nodeDeleteCount: graphPayload.nodeDeletes.length,
					relationDeleteCount: graphPayload.relationDeletes.length,
					schemaSuggestionCount: countSchemaSuggestions(graphPayload.schemaSuggestions),
					ambiguityCount: reviewSignals.ambiguityCount,
					contradictionCount: reviewSignals.contradictionCount,
				};
			} catch {
				// unparseable text is still restored; the reviewer sees the parse error when opening it
			}
			await this.vectorStore.upsertHitlNote({ ...proposal, status: "pending", ...counts });
		}
		return { restoredProposals: proposals.length };
	}

	// Drops the whole proposal collection (admin wipe).
	async clearAllProposals(): Promise<{ deletedProposals: number; clearedCollections: string[] }> {
		const count = (await this.vectorStore.listHitlNotePage({ status: "", limit: 1 })).total;
		const clearedCollections = await this.vectorStore.clearHitlCollection();
		return { deletedProposals: count, clearedCollections };
	}

	// Pending proposals ranked by meaning (vector search over the proposal collection). Always unverified.
	async searchProposals({ query, limit = 10 }: { query: string; limit?: number }) {
		this.requireProposalStore();
		const notes = await this.vectorStore.queryHitlNotes(query, limit);
		return notes.map((note) => ({ ...this.listItem(note), distance: note.distance, verified: false }));
	}

	// Pending changes that would touch one node: its own records and relations that use it.
	async proposalsTouchingNode(nodeId: string) {
		this.requireProposalStore();
		const notes = await this.vectorStore.listHitlNotes({ status: "pending", limit: PREVIEW_NOTE_LIMIT });
		const touching: { id: string; author: string; createdAt: string; verified: false; changes: ReturnType<typeof changesTouchingNode> }[] = [];
		for (const note of notes) {
			let graphPayload: NormalizedPayload;
			try {
				({ graphPayload } = this.parseRecords(note.llmResponse));
			} catch {
				continue;
			}
			const changes = changesTouchingNode(graphPayload, nodeId);
			if (changes.length > 0) {
				touching.push({ id: note.id, author: note.userName, createdAt: note.createdAt, verified: false, changes });
			}
		}

		return touching;
	}

	// One proposal for review: its detail, plus every record next to the current graph value it would change.
	async getProposalReview({ ref }: { ref: string }) {
		const note = await this.getProposal(await this.resolveRef(ref));
		const proposal = this.noteDetail(note);
		const records = proposal.records ?? { nodes: [], relations: [], nodeDeletes: [], relationDeletes: [] } as Pick<ProposalRecords, "nodes" | "relations" | "nodeDeletes" | "relationDeletes">;
		const currentNodes = new Map((await this.graphStore.getNodesByIds(
			[...records.nodes, ...records.nodeDeletes].map((record) => record.id),
		)).map((node) => [node.id, node]));
		const currentRelations = new Map((await this.graphStore.getRelationsByIds(
			[...records.relations, ...records.relationDeletes].map((record) => record.id),
		)).map((relation) => [relation.id, relation]));

		const currentNode = (id: string) => {
			const node = currentNodes.get(id);
			return node ? nodeFields(node) : null;
		};
		const currentRelation = (id: string) => {
			const relation = currentRelations.get(id);
			return relation ? relationFields(relation) : null;
		};
		const changes = [
			...records.nodes.map((record) => ({
				kind: "node",
				operation: record.operation,
				id: record.id,
				proposed: nodeFields(record),
				current: currentNode(record.id),
				reviewSignal: record.metadata || "",
			})),
			...records.nodeDeletes.map((record) => ({
				kind: "node",
				operation: "delete",
				id: record.id,
				proposed: null,
				current: currentNode(record.id),
				reviewSignal: record.metadata || "",
			})),
			...records.relations.map((record) => ({
				kind: "relation",
				operation: record.operation,
				id: record.id,
				proposed: relationFields(record),
				current: currentRelation(record.id),
				reviewSignal: record.metadata || "",
			})),
			...records.relationDeletes.map((record) => ({
				kind: "relation",
				operation: "delete",
				id: record.id,
				proposed: null,
				current: currentRelation(record.id),
				reviewSignal: record.metadata || "",
			})),
		];

		return { proposal, changes };
	}

	// One proposal merged over the approved graph around it. `llmResponse` previews unsaved edits.
	async previewProposal({ noteId, depth = 2, llmResponse }: { noteId: string; depth?: number; llmResponse?: string }) {
		const note = await this.getProposal(noteId);
		const text = llmResponse === undefined ? note.llmResponse : requireString(llmResponse, "llmResponse");
		const { graphPayload } = this.parseRecords(text);
		const pendingNodeIds = new Set<string>();
		for (const node of graphPayload.nodes) {
			pendingNodeIds.add(node.id);
		}
		for (const nodeDelete of graphPayload.nodeDeletes) {
			pendingNodeIds.add(nodeDelete.id);
		}
		for (const item of [...graphPayload.relations, ...graphPayload.relationDeletes]) {
			pendingNodeIds.add(item.sourceId);
			pendingNodeIds.add(item.targetId);
		}

		const approvedContext: PreviewGraph = pendingNodeIds.size > 0
			? await this.graphStore.expandFromNodes([...pendingNodeIds], depth)
			: { nodes: [], relations: [] };

		return {
			...mergeHitlPayloadIntoGraph(approvedContext, note, graphPayload),
			depth,
			note: this.noteSummary(note).summary,
			schema: this.currentSchema(),
		};
	}

	// Every pending proposal merged over the approved graph preview.
	async previewAll(limit: number) {
		this.requireProposalStore();
		const approvedGraph = await this.graphStore.getGraphPreview(limit);
		const notes = await this.vectorStore.listHitlNotes({ status: "pending", limit: PREVIEW_NOTE_LIMIT });
		let previewGraph: PreviewGraph = {
			nodes: approvedGraph.nodes ?? [],
			relations: approvedGraph.relations ?? [],
		};
		const warnings: { id: string; message: string }[] = [];
		for (const note of notes) {
			try {
				const { graphPayload } = this.parseRecords(note.llmResponse);
				previewGraph = mergeHitlPayloadIntoGraph(previewGraph, note, graphPayload);
			} catch (error) {
				warnings.push({ id: note.id, message: error instanceof Error ? error.message : String(error) });
			}
		}

		return {
			...previewGraph,
			limit,
			pendingNotes: notes.map((note) => this.noteSummary(note).summary),
			warnings,
			schema: this.currentSchema(),
		};
	}

	// ---------------------------------------------------------------------------------------------------
	// Submitting extractions
	// ---------------------------------------------------------------------------------------------------

	// Text ingestion: IngestionService extracts, then submit() decides between applying and proposing.
	async ingestText({ text, source, userName, scope = "" }: { text: string; source?: string; userName?: string; scope?: string }) {
		return this.ingestionService.ingestText({
			text,
			source,
			userName,
			scope,
			submit: (prepared) => this.submit(prepared),
		});
	}

	// Records an external agent extracted (MCP apply-ingestion). Prepared exactly like a text ingestion,
	// including reconciliation with pending proposals.
	async submitRecords({ graphRecords, text, userName, source, scope: requestedScope = "", debugLogger }: {
		graphRecords: string;
		text: string;
		userName?: string;
		source?: string;
		// A scope value as an agent sends it (one value per dimension); normalized here.
		scope?: ScopeInput;
		debugLogger?: DebugLogger | null;
	}) {
		const graphSchema = this.currentSchema();
		const scope = normalizeScopeFilter(requestedScope, graphSchema);
		const pendingHitl = await this.ingestionService.retrievePendingHitlContext({ text, graphSchema });
		const { graphPayload, proposalText } = await this.ingestionService.prepareExtraction({
			extractedGraph: parseGraphExtraction(graphRecords),
			rawResponse: graphRecords,
			pendingHitl,
			graphSchema,
			scope,
		});

		return this.submit({ text, source, userName, scope, graphPayload, proposalText, debugLogger });
	}

	// Auto mode applies only clean creates and updates; hitl mode, or any review reason, stores a proposal.
	// `scope` is the ingest scope; it is stored on a proposal so regeneration uses the same scope.
	async submit({ text, source, userName, scope = "", graphPayload, proposalText, debugLogger = null, startedAt = Date.now() }: {
		text: string;
		source?: string;
		userName?: string;
		scope?: string;
		graphPayload: NormalizedPayload;
		proposalText: string;
		debugLogger?: DebugLogger | null;
		startedAt?: number;
	}): Promise<PendingProposal | AppliedGraph> {
		const pendingReasons = reviewReasons(graphPayload);
		if (this.mode === "hitl" || pendingReasons.length > 0) {
			logStep(debugLogger, this.mode === "hitl"
				? "[ingest] HITL mode enabled; storing pending proposal in vector store."
				: `[ingest] Review required (${pendingReasons.join(", ")}); forcing HITL proposal instead of applying graph mutations.`);
			const pendingProposal = await this.storeProposal({
				text,
				source,
				userName: userName || this.defaultUserName,
				scope,
				proposalText,
				graphPayload,
				debugLogger,
			});
			logStep(debugLogger, `[ingest] Stored HITL proposal ${pendingProposal.hitlNote.id} in ${Date.now() - startedAt} ms. No graph mutations were applied.`);
			return pendingProposal;
		}

		logStep(debugLogger, "[ingest] Applying graph mutations to graph store and vector index...");
		const storedGraph = await this.graphWriter.applyPayload(graphPayload, { debugLogger });
		debugLogger?.json("Applied Graph Mutations", {
			upsertedNodes: storedGraph.nodes.length,
			upsertedRelations: storedGraph.relations.length,
			deletedNodeIds: storedGraph.deletedNodeIds,
			deletedRelationIds: storedGraph.deletedRelationIds,
		});
		logStep(
			debugLogger,
			`[ingest] Applied mutations in ${Date.now() - startedAt} ms: upserted ${storedGraph.nodes.length} node(s), upserted ${storedGraph.relations.length} relation(s), deleted ${storedGraph.deletedNodeIds.length} node(s), deleted ${storedGraph.deletedRelationIds.length} relation(s).`,
		);
		return storedGraph;
	}

	async storeProposal({ text, source, userName, scope = "", proposalText, graphPayload, debugLogger = null }: {
		text: string;
		source?: string;
		userName?: string;
		scope?: string;
		proposalText: string;
		graphPayload: NormalizedPayload;
		debugLogger?: DebugLogger | null;
	}): Promise<PendingProposal> {
		if (typeof this.vectorStore.upsertHitlNote !== "function") {
			throw new Error("The configured vector store does not support HITL notes.");
		}

		const reviewSignals = countReviewSignals(graphPayload);
		const counts = {
			nodeCount: graphPayload.nodes.length,
			relationCount: graphPayload.relations.length,
			nodeDeleteCount: graphPayload.nodeDeletes.length,
			relationDeleteCount: graphPayload.relationDeletes.length,
			schemaSuggestionCount: countSchemaSuggestions(graphPayload.schemaSuggestions),
			ambiguityCount: reviewSignals.ambiguityCount,
			contradictionCount: reviewSignals.contradictionCount,
		};
		const hitlNote = await this.vectorStore.upsertHitlNote({
			id: createHitlNoteId(),
			status: "pending",
			userName: userName || this.defaultUserName,
			source,
			scope,
			createdAt: new Date().toISOString(),
			userInput: text,
			llmResponse: proposalText,
			...counts,
		});

		debugLogger?.json("Stored HITL Proposal", {
			id: hitlNote.id,
			collection: hitlNote.collection,
			metadata: hitlNote.metadata,
			...counts,
		});
		debugLogger?.section("Stored HITL Chroma Document", hitlNote.document);

		return {
			status: "pending_hitl",
			applied: false,
			hitlNote,
			nodes: graphPayload.nodes,
			relations: graphPayload.relations,
			nodeDeletes: graphPayload.nodeDeletes,
			relationDeletes: graphPayload.relationDeletes,
			deletedNodeIds: [],
			deletedRelationIds: [],
			schemaSuggestions: graphPayload.schemaSuggestions,
			schemaViolations: graphPayload.schemaViolations ?? [],
			schemaWarnings: graphPayload.schemaWarnings,
			reviewReasons: reviewReasons(graphPayload),
		};
	}

	// ---------------------------------------------------------------------------------------------------
	// Reviewing proposals
	// ---------------------------------------------------------------------------------------------------

	async saveReviewerNotes({ noteId, reviewerNotes }: { noteId: string; reviewerNotes?: string }): Promise<Proposal> {
		const note = await this.getProposal(noteId);
		await this.vectorStore.upsertHitlNote({
			...note,
			reviewerNotes: String(reviewerNotes ?? "").trim(),
		});

		return this.getProposal(noteId);
	}

	// Approves the proposal text, or the reviewer's edited text. Type suggestions in it count as approved;
	// they are written to the schema only after the graph apply succeeds.
	async approve({ noteId, reviewedBy, llmResponse }: { noteId: string; reviewedBy?: string; llmResponse?: string }) {
		const note = await this.getProposal(noteId);
		requireString(reviewedBy, "reviewedBy");
		const text = requireString(llmResponse ?? note.llmResponse, "llmResponse");

		const extractedGraph = parseGraphExtraction(text);
		const baseSchema = this.currentSchema();
		const approvalSchema = buildApprovalSchema(baseSchema, extractedGraph.schemaSuggestions);
		const graphPayload = normalizeGraphPayload(extractedGraph, { schema: approvalSchema });
		if (graphPayload.schemaViolations.length > 0) {
			throw schemaViolationError(graphPayload);
		}

		// Also checks relation endpoints against the graph.
		const storedGraph = await this.graphWriter.applyPayload(graphPayload);
		mergeSchemaTypes(baseSchema, extractedGraph.schemaSuggestions);
		await this.vectorStore.deleteHitlNotes([note.id]);

		return { note, storedGraph, graphPayload };
	}

	async reject({ noteId }: { noteId: string }): Promise<Proposal> {
		const note = await this.getProposal(noteId);
		await this.vectorStore.deleteHitlNotes([note.id]);
		return note;
	}

	// UI regeneration: re-runs the extraction on the original input with the reviewer notes and the current
	// draft as baseline, then overwrites the proposal. The note is untouched if anything fails.
	async regenerate({ noteId, reviewerNotes, previousProposal, regeneratedBy }: { noteId: string; reviewerNotes?: string; previousProposal?: string; regeneratedBy?: string }) {
		const note = await this.getProposal(noteId);
		requireString(regeneratedBy, "reviewedBy");
		const startedAt = Date.now();
		const debugLogger = createDebugLogger({
			...this.logging,
			name: "ingest-regenerate",
			scope: "ingest",
		});

		try {
			const notes = String(reviewerNotes ?? note.reviewerNotes ?? "").trim();
			const baseline = String(previousProposal || note.llmResponse || "").trim();
			logStep(debugLogger, `[regenerate] Regenerating HITL proposal ${note.id} for ${regeneratedBy || "unknown"}.`);

			const { graphSchema, existingContext, extractionPrompt } = await this.ingestionService.buildHitlRegenerationPrompt({
				note,
				reviewerNotes: notes,
				previousProposal: baseline,
			});
			debugLogger.section("Reviewer Notes", notes);
			debugLogger.section("Rendered Regeneration Prompt", extractionPrompt);

			logStep(debugLogger, "[regenerate] Sending regeneration prompt to LLM...");
			const { extractedGraph, rawResponse } = await this.ingestionService.extractGraphWithRawResponse({
				text: note.userInput,
				extractionPrompt,
				debugLogger,
			});
			debugLogger.section("Raw Regeneration Response", rawResponse);

			const result = await this.storeRegeneration({
				note,
				rawResponse,
				extractedGraph,
				existingContext,
				graphSchema,
				reviewerNotes: notes,
				regeneratedBy,
				origin: "ui",
			});
			logStep(debugLogger, `[regenerate] Overwrote HITL proposal ${note.id} in ${Date.now() - startedAt} ms.`);
			return result;
		} catch (error) {
			logStep(debugLogger, `[regenerate] Failed after ${Date.now() - startedAt} ms: ${error instanceof Error ? error.message : String(error)}`);
			debugLogger.json("Regeneration Error", errorDetails(error));
			throw error;
		}
	}

	// Overwrites the note's proposal (UI regeneration, or MCP apply-regeneration with an agent's records).
	// Parsing happens first, so an unparseable response leaves the note untouched.
	async storeRegeneration({
		note,
		rawResponse,
		extractedGraph = null,
		existingContext = null,
		graphSchema = null,
		reviewerNotes,
		regeneratedBy,
		origin,
	}: {
		note: Proposal;
		rawResponse: string;
		extractedGraph?: RawGraphPayload | null;
		existingContext?: Pick<ExistingContext, "pendingHitl"> | null;
		graphSchema?: GraphSchema | null;
		reviewerNotes?: string;
		regeneratedBy?: string;
		origin: string;
	}): Promise<{ note: Proposal; graphPayload: NormalizedPayload }> {
		const schema = graphSchema ?? this.currentSchema();
		const parsedGraph = extractedGraph ?? parseGraphExtraction(rawResponse);
		// The parser returns an empty graph for unparseable text; never overwrite a proposal with nothing.
		if (recordCount(parsedGraph) === 0) {
			throw httpError("The regenerated response contains no graph records, so the proposal was not changed.", 400);
		}
		const pendingHitl = existingContext?.pendingHitl ?? await this.ingestionService.retrievePendingHitlContext({
			text: note.userInput,
			graphSchema: schema,
			excludeNoteIds: [note.id],
		});
		const { graphPayload, proposalText } = await this.ingestionService.prepareExtraction({
			extractedGraph: parsedGraph,
			rawResponse,
			pendingHitl,
			graphSchema: schema,
			scope: note.scope || "",
		});
		const reviewSignals = countReviewSignals(graphPayload);

		await this.vectorStore.upsertHitlNote({
			...note,
			llmResponse: proposalText,
			nodeCount: graphPayload.nodes.length,
			relationCount: graphPayload.relations.length,
			nodeDeleteCount: graphPayload.nodeDeletes.length,
			relationDeleteCount: graphPayload.relationDeletes.length,
			schemaSuggestionCount: countSchemaSuggestions(graphPayload.schemaSuggestions),
			ambiguityCount: reviewSignals.ambiguityCount,
			contradictionCount: reviewSignals.contradictionCount,
			reviewerNotes: String(reviewerNotes ?? "").trim(),
			regenerated: true,
			regeneratedBy: regeneratedBy || "unknown",
			regeneratedAt: new Date().toISOString(),
			regenerationOrigin: origin,
		});

		return {
			note: await this.getProposal(note.id),
			graphPayload,
		};
	}

	// ---------------------------------------------------------------------------------------------------
	// Manual proposals (main page) and direct reviewer edits (/hitl)
	// ---------------------------------------------------------------------------------------------------

	// Stores hand-made records as a proposal, checked against the graph like any extraction.
	async proposeRecords({ records, userInput, userName }: { records: FormRecords; userInput: string; userName: string }) {
		this.requireProposalStore();
		const requestedText = formatGraphRecords(records);
		const { graphPayload: parsedPayload } = this.parseRecords(requestedText);
		const { graphPayload, changed } = await resolveGraphPayload(parsedPayload, this.graphStore);
		const proposal = await this.storeProposal({
			text: userInput,
			source: "manual",
			userName,
			proposalText: changed ? formatGraphRecords(graphPayload) : requestedText,
			graphPayload,
		});

		return { ...proposal, triplets: buildTriplets(graphPayload) };
	}

	// A relation implies both nodes exist; a typo in the relation form must not create a node.
	async requireExistingEndpoints(relation: Pick<GraphRelation, "sourceId" | "targetId">): Promise<void> {
		const endpointIds = [...new Set([relation.sourceId, relation.targetId])];
		const existingIds = new Set(await this.graphStore.getExistingNodeIds(endpointIds));
		const missingIds = endpointIds.filter((id) => !existingIds.has(id));
		if (missingIds.length > 0) {
			throw httpError(`Relation endpoints must be existing nodes. Not found: ${missingIds.join(", ")}.`, 400);
		}
	}

	async proposeNode({ body, nodeId = "", userName }: { body: RecordFormFields; nodeId?: string; userName?: string }) {
		const node = this.requireValidScope(normalizeManualNode(body, nodeId, this.currentSchema()), "node");
		const user = requireUserName(userName);
		return this.proposeRecords({
			records: { nodes: [{ ...node, operation: nodeId ? "update" : "create" }] },
			userInput: `${user} requested node ${nodeId ? "update" : "creation"} for ${node.label}.`,
			userName: user,
		});
	}

	async proposeNodeDelete({ nodeId, userName }: { nodeId: string; userName?: string }) {
		const user = requireUserName(userName);
		const existingNode = await this.graphStore.getNode(nodeId);
		const nodeName = graphNameFromId(nodeId);
		return this.proposeRecords({
			records: { nodeDeletes: [{ name: nodeName }] },
			userInput: `${user} requested node deletion for ${existingNode?.label || nodeName}.`,
			userName: user,
		});
	}

	// An edit of an existing relation is proposed as a delete of the old relation plus a create of the new one.
	async proposeRelation({ body, relationId = "", userName }: { body: RecordFormFields; relationId?: string; userName?: string }) {
		const relation = this.requireValidScope(normalizeManualRelation(body, relationId), "relation");
		const user = requireUserName(userName);
		await this.requireExistingEndpoints(relation);
		const existingRelation = relationId ? await this.graphStore.getRelation(relationId) : null;
		const records: FormRecords = existingRelation
			? { relationDeletes: [existingRelation], relations: [{ ...relation, operation: "create" }] }
			: { relations: [{ ...relation, operation: relationId ? "update" : "create" }] };
		return this.proposeRecords({
			records,
			userInput: `${user} requested relation ${relationId ? "update" : "creation"} for ${relation.relation}.`,
			userName: user,
		});
	}

	async proposeRelationDelete({ relationId, userName }: { relationId: string; userName?: string }) {
		const user = requireUserName(userName);
		const relation = await this.graphStore.getRelation(relationId);
		if (!relation) {
			throw httpError("Relation was not found.", 404);
		}
		return this.proposeRecords({
			records: { relationDeletes: [relation] },
			userInput: `${user} requested relation deletion for ${relation.relation}.`,
			userName: user,
		});
	}

	// A reviewer's direct edit is written at once when it fits the schema; otherwise it becomes a proposal,
	// so a new type can still be approved through HITL. Returns { pending } or { node } / { relation }.
	// Checked against the graph too, so the rules for new nodes (such as the name prefix) apply to direct edits.
	async proposalIfSchemaInvalid({ records, userInput, reviewedBy }: { records: FormRecords; userInput: string; reviewedBy: string }) {
		const { graphPayload } = await resolveGraphPayload(this.parseRecords(formatGraphRecords(records)).graphPayload, this.graphStore);
		if (graphPayload.schemaViolations.length === 0) {
			return null;
		}

		return this.proposeRecords({ records, userInput, userName: reviewedBy });
	}

	async editNode({ body, nodeId = "", reviewedBy }: { body: RecordFormFields; nodeId?: string; reviewedBy?: string }) {
		this.requireDirectEditSupport();
		const reviewer = requireString(reviewedBy, "reviewedBy");
		const node = this.requireValidScope(normalizeManualNode(body, nodeId, this.currentSchema()), "node");
		const pending = await this.proposalIfSchemaInvalid({
			records: { nodes: [{ ...node, operation: nodeId ? "update" : "create" }] },
			userInput: `${reviewer} requested node ${nodeId ? "update" : "creation"} for ${node.label}.`,
			reviewedBy: reviewer,
		});
		if (pending) {
			return { pending };
		}
		if (!scopeEnabled("node") && nodeId) {
			node.scope = (await this.graphStore.getNode(nodeId))?.scope ?? [];
		}

		return { node: await this.graphWriter.writeNode(node) };
	}

	async deleteNode({ nodeId, reviewedBy }: { nodeId: string; reviewedBy?: string }) {
		this.requireDirectEditSupport();
		requireString(reviewedBy, "reviewedBy");
		return this.graphWriter.deleteNode(nodeId);
	}

	// The id is recomputed from source, relation and target, so a changed relation or endpoint gets its
	// canonical id; the old relation is replaced in the same write.
	async editRelation({ body, relationId = "", reviewedBy }: { body: RecordFormFields; relationId?: string; reviewedBy?: string }) {
		this.requireDirectEditSupport();
		const reviewer = requireString(reviewedBy, "reviewedBy");
		const relation = this.requireValidScope(normalizeManualRelation(body), "relation");
		await this.requireExistingEndpoints(relation);
		const pending = await this.proposalIfSchemaInvalid({
			records: { relations: [{ ...relation, operation: relationId ? "update" : "create" }] },
			userInput: `${reviewer} requested relation ${relationId ? "update" : "creation"} for ${relation.relation}.`,
			reviewedBy: reviewer,
		});
		if (pending) {
			return { pending };
		}
		if (!scopeEnabled("relation") && relationId) {
			relation.scope = (await this.graphStore.getRelation(relationId))?.scope ?? [];
		}

		return { relation: await this.graphWriter.writeRelation(relation, { replaceId: relationId }) };
	}

	async deleteRelation({ relationId, reviewedBy }: { relationId: string; reviewedBy?: string }) {
		this.requireDirectEditSupport();
		requireString(reviewedBy, "reviewedBy");
		return this.graphWriter.deleteRelation(relationId);
	}
}

import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import * as z from "zod/v4";

import { normalizeScopeFilter } from "../../../core/contracts/scope.ts";
import type { Proposal } from "../../../core/contracts/records.ts";
import type { ExistingContext } from "../../../core/ingestion/ingestionService.ts";
import { createDebugLogger } from "../../../core/logging/debugLogger.ts";
import { buildExtractionPrompt } from "../../../core/prompts/promptRegistry.ts";
import { RECORD_BLOCK, compactNode, hitlShortRef, payloadCounts, searchedBy } from "../toolSupport.ts";
import type { SearchSwitches, ToolContext } from "../toolSupport.ts";

// Proposing knowledge: MindMesh hands out its extraction prompt and context, the agent extracts, and the
// records go through the same HITL path as the web UI. Also regeneration with reviewer notes.

// How well MindMesh's own retrieval covered the text, so the agent knows when to look entities up itself.
function retrievalQuality(existingContext: ExistingContext, search: SearchSwitches) {
	const entryNodes = existingContext.entryNodes ?? [];
	const distances = entryNodes.map((entry) => entry.distance).filter((distance): distance is number => Number.isFinite(distance));
	const closestDistance = distances.length > 0 ? Math.min(...distances) : null;
	return {
		entryNodeCount: entryNodes.length,
		retrievedNodeCount: existingContext.graph.nodes.length,
		pendingNodeCount: existingContext.pendingHitl.graph.nodes.length,
		closestDistance,
		note: entryNodes.length === 0
			? "MindMesh retrieved no existing nodes for this text. Every entity is either new or named differently in the graph: look each one up with search_nodes before creating it."
			: `MindMesh retrieved ${existingContext.graph.nodes.length} node(s) with one search over the whole text, ${searchedBy(search)}${closestDistance === null ? "" : ` (closest distance ${closestDistance.toFixed(3)}; lower is closer)`}. Entities named differently in the graph can be missing: look up every entity in the text that is not in retrievedNodes or pendingNodes.`,
	};
}

// Notes passed in chat win over notes saved in the UI; one of them is required.
function resolveReviewerNotes(notes: string | undefined, note: Proposal): { reviewerNotes: string; notesSource: "chat" | "saved" } {
	const chatNotes = String(notes ?? "").trim();
	if (chatNotes) {
		return { reviewerNotes: chatNotes, notesSource: "chat" };
	}

	const savedNotes = String(note.reviewerNotes ?? "").trim();
	if (savedNotes) {
		return { reviewerNotes: savedNotes, notesSource: "saved" };
	}

	throw Object.assign(new Error(`Proposal ${hitlShortRef(note.id)} has no saved reviewer notes. Pass \`notes\` with the user's instructions.`), { status: 400 });
}

const ingestInstructions = (asksUser: boolean): string => [
	"1. Treat `extractionSystemPrompt` as your extraction instructions and follow its record format exactly.",
	"2. The text is the only source of new facts. `retrievedNodes`, `pendingNodes`, and the context inside the prompt are only for recognising entities that already exist.",
	"3. Before extracting, check every entity the text mentions against `retrievedNodes` and `pendingNodes` (see `retrievalQuality`). For each one that is missing, call `search_nodes` with its name, then with a short description, and `get_node` to confirm; reuse the exact existing name. Create a node only when nothing matches.",
	"4. Write the complete record block between <start#$#$> and </end#$#$>.",
	`5. Call \`submit_ingest\` with \`records\` (the whole block), \`text\` (the original text), ${asksUser ? "`author` (the user's name; ask them if they have not given it in this chat), " : ""}and the same \`scope\` as here when scopes are in use.`,
	"6. Tell the user the outcome: applied, or pending with its ref and review reasons.",
].join("\n");

const regenerateInstructions = (asksUser: boolean): string => [
	"1. Treat `extractionSystemPrompt` as your extraction instructions; it already contains the original input, the context, the reviewer notes, and the previous proposal.",
	"2. The reviewer notes have the highest priority: apply them without breaking the schema or the record format.",
	"3. Keep every record of `previousProposal` unchanged unless the notes ask for a change.",
	"4. If the notes mention entities that are not in `retrievedNodes`, look them up with `search_nodes` / `get_node` first and reuse exact names.",
	"5. Write the COMPLETE revised block (not a diff) between <start#$#$> and </end#$#$>.",
	`6. Call \`submit_regeneration\` with \`ref\`, \`records\`, ${asksUser ? "`author` (the user's name; ask them if they have not given it in this chat), " : ""}and \`notes\` (the \`reviewerNotes\` returned here).`,
	"7. Tell the user the proposal was regenerated and give its ref; it stays pending for approval.",
].join("\n");

export function registerIngestTools({ services, search, scopes, author: proposalAuthor, readTool, registerTool }: ToolContext): void {
	const { config, prompts, hitlService, ingestionService } = services;
	const { nodeScopes, ingestScope } = scopes;
	const { asksUser, authorArgument, authorName } = proposalAuthor;
	// In auto mode submit_ingest can apply updates directly, which overwrite stored values.
	const submitIngestAnnotations: ToolAnnotations = {
		readOnlyHint: false,
		destructiveHint: ingestionService.ingestion.mode !== "hitl",
		idempotentHint: false,
		openWorldHint: false,
	};

	readTool(
		"get_ingest_prompt",
		"Get Ingest Prompt",
		[
			"Step 1 of adding knowledge from the user's text. Runs MindMesh's own retrieval and returns its exact extraction prompt (record format, schema types, field guidance, retrieved context), the retrieved and pending nodes, a retrieval quality note, and instructions. ",
			"MindMesh's retrieval is one search over the whole text and can miss entities named differently: check every entity the text mentions against retrievedNodes and pendingNodes, and look up the missing ones with search_nodes / get_node before extracting. Then call submit_ingest.",
			nodeScopes ? " The scope is required: for each scope dimension the user has not given for the text, ask them first." : "",
		].join(""),
		{
			text: z.string().describe("The text to add to the knowledge graph."),
			...ingestScope,
		},
		async ({ text, scope: requestedScope }) => {
			const graphSchema = hitlService.currentSchema();
			const scope = normalizeScopeFilter(requestedScope, graphSchema);
			const existingContext = await ingestionService.retrieveExistingContext({ text, graphSchema });
			return {
				scope,
				extractionSystemPrompt: buildExtractionPrompt(prompts.extractionSystemTemplate, {
					graphSchema,
					existingGraphContext: existingContext.context,
					userInput: text,
					scope,
				}),
				retrievedNodes: existingContext.graph.nodes.map(compactNode),
				pendingNodes: existingContext.pendingHitl.graph.nodes.map((node) => ({
					...compactNode(node),
					ref: hitlShortRef(node.hitlNoteId),
					verified: false,
				})),
				retrievalQuality: retrievalQuality(existingContext, search),
				ingestionMode: ingestionService.ingestion.mode,
				instructions: ingestInstructions(asksUser),
			};
		},
	);

	registerTool(
		"submit_ingest",
		submitIngestAnnotations,
		"Submit Ingest",
		[
			"Step 2 of adding knowledge: submits the records you extracted following get_ingest_prompt. ",
			"MindMesh checks them against the schema and the graph, reconciles them with pending proposals, then applies clean creates and updates directly in auto mode, or stores a pending proposal for human review (always in hitl mode, and for any schema violation, ambiguity, contradiction, or delete). ",
			"Returns the status, the proposal ref when pending, and the review reasons.",
		].join(""),
		{
			records: z.string().describe(`The extracted records: ${RECORD_BLOCK}.`),
			text: z.string().describe("The original text the records were extracted from."),
			...ingestScope,
			...authorArgument("Who provided the text."),
			source: z.string().optional().describe("Short source label. Default mcp."),
		},
		async ({ records, text, scope, author, source }) => {
			const userName = authorName(author);
			const result = await hitlService.submitRecords({
				graphRecords: records,
				text,
				scope,
				userName,
				source: String(source || "mcp").trim() || "mcp",
				debugLogger: createDebugLogger({ ...config.logging, name: "ingest" }),
			});
			// A proposal stored for review, or null when the records were applied.
			const pending = "hitlNote" in result ? result : null;
			const status = pending?.status ?? "applied";
			return {
				status,
				applied: status === "applied",
				ref: hitlShortRef(pending?.hitlNote.id),
				id: pending?.hitlNote.id ?? null,
				...(pending?.hitlNote.indexWarning ? { warning: pending.hitlNote.indexWarning } : {}),
				reviewReasons: pending?.reviewReasons ?? [],
				counts: payloadCounts(result),
				nodeIds: (result.nodes ?? []).map((node) => node.id),
				relationIds: (result.relations ?? []).map((relation) => relation.id),
				schemaViolations: pending?.schemaViolations ?? [],
				schemaWarnings: pending?.schemaWarnings ?? [],
			};
		},
	);

	readTool(
		"get_regenerate_prompt",
		"Get Regenerate Prompt",
		[
			"Step 1 of revising a pending proposal with reviewer notes. Accepts the proposal id or short ref; notes given here (from chat) win over notes saved in the HITL UI, and one of them is required. ",
			"Returns the extraction prompt plus the reviewer-revision section (notes and previous proposal), the original text, the retrieved nodes, and instructions. Then call submit_regeneration.",
		].join(""),
		{
			ref: z.string().describe("Proposal id (hitl:...) or short ref such as #d964db."),
			notes: z.string().optional().describe("The user's instructions for the revision. Omit to use the notes saved on the proposal."),
		},
		async ({ ref, notes }) => {
			const noteId = await hitlService.resolveRef(ref);
			const note = await hitlService.getProposal(noteId);
			const { reviewerNotes, notesSource } = resolveReviewerNotes(notes, note);
			const { existingContext, extractionPrompt } = await ingestionService.buildHitlRegenerationPrompt({
				note,
				reviewerNotes,
				previousProposal: note.llmResponse,
			});
			return {
				ref: hitlShortRef(noteId),
				id: noteId,
				reviewerNotes,
				notesSource,
				originalText: note.userInput,
				scope: note.scope || "",
				previousProposal: note.llmResponse,
				extractionSystemPrompt: extractionPrompt,
				retrievedNodes: existingContext.graph.nodes.map(compactNode),
				instructions: regenerateInstructions(asksUser),
			};
		},
	);

	registerTool(
		"submit_regeneration",
		{ readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
		"Submit Regeneration",
		"Step 2 of revising a pending proposal: overwrites it with your complete revised records and saves the reviewer notes on it. The records are checked before anything is written, so an invalid block leaves the proposal unchanged. The proposal stays pending for human approval.",
		{
			ref: z.string().describe("Proposal id (hitl:...) or short ref such as #d964db."),
			records: z.string().describe(`The revised records: ${RECORD_BLOCK}.`),
			notes: z.string().optional().describe("The reviewer notes used for this revision. Omit to keep the notes saved on the proposal."),
			...authorArgument("Who asked for the revision."),
		},
		async ({ ref, records, notes, author }) => {
			const regeneratedBy = authorName(author);
			const noteId = await hitlService.resolveRef(ref);
			const note = await hitlService.getProposal(noteId);
			const { reviewerNotes } = resolveReviewerNotes(notes, note);
			const { note: updatedNote, graphPayload } = await hitlService.storeRegeneration({
				note,
				rawResponse: records,
				reviewerNotes,
				regeneratedBy,
				origin: "agent",
			});
			return {
				status: "pending_hitl",
				ref: hitlShortRef(noteId),
				id: noteId,
				regeneratedBy: updatedNote.regeneratedBy,
				regeneratedAt: updatedNote.regeneratedAt,
				reviewerNotes: updatedNote.reviewerNotes,
				counts: payloadCounts(graphPayload),
				schemaViolations: graphPayload.schemaViolations ?? [],
				schemaWarnings: graphPayload.schemaWarnings ?? [],
			};
		},
	);

	registerTool(
		"save_reviewer_notes",
		{ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		"Save Reviewer Notes",
		"Saves reviewer notes on a pending proposal (replacing earlier notes), for a human reviewer or a later regeneration. The proposal itself is not changed.",
		{
			ref: z.string().describe("Proposal id (hitl:...) or short ref such as #d964db."),
			notes: z.string().describe("The notes to save."),
		},
		async ({ ref, notes }) => {
			const noteId = await hitlService.resolveRef(ref);
			const note = await hitlService.saveReviewerNotes({ noteId, reviewerNotes: notes });
			return { ref: hitlShortRef(noteId), id: noteId, reviewerNotes: note.reviewerNotes };
		},
	);
}

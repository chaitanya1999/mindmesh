import * as z from "zod/v4";

import { DECISION_TOOL, RECORD_BLOCK, hitlShortRef, proposalSummary, searchedBy } from "../toolSupport.ts";
import type { ToolContext } from "../toolSupport.ts";

// Pending proposals: read tools (always unverified knowledge) and the review decisions, which are registered
// only when config.mcp.allowReviewDecisions is true.

export function registerProposalTools({ services, search, scopes, readTool }: ToolContext): void {
	const { hitlService } = services;
	const { nodeScopes, scopeArgument } = scopes;

	readTool(
		"search_proposals",
		"Search Proposals",
		`Finds pending (unapproved) proposals ${searchedBy(search)}; \`matchedBy\` says which search found each one. Results are unverified knowledge, never approved facts. Use get_proposal with a result's ref for details.`,
		{
			query: z.string().describe("Topic or text to search pending proposals for."),
			limit: z.number().int().min(1).max(50).optional().describe("Maximum results. Default 10."),
		},
		async ({ query, limit }) => ({
			results: (await hitlService.searchProposals({ query, limit })).map(proposalSummary),
		}),
	);

	readTool(
		"list_proposals",
		"List Proposals",
		"The pending proposal review queue, oldest first, with counts and review signals (ambiguity, contradiction). Filters apply to all pending proposals. Use get_proposal with a ref for details.",
		{
			signal: z.enum(["ambiguity", "contradiction"]).optional().describe("Only proposals with this review signal."),
			operation: z.enum(["create", "update", "delete"]).optional().describe("Only proposals containing this kind of change."),
			author: z.string().optional().describe("Only proposals by this user."),
			source: z.string().optional().describe("Only proposals from this source (for example web, mcp, manual)."),
			...(nodeScopes ? { scope: scopeArgument(false).optional().describe("Only proposals whose ingest scope matches (a dimension the proposal does not name matches).") } : {}),
			limit: z.number().int().min(1).max(100).optional().describe("Maximum results. Default 20."),
		},
		async ({ signal, operation, author, source, scope, limit = 20 }) => {
			const { notes, total } = await hitlService.listProposals({ limit, filter: { signal, operation, author, source, scope } });
			return { total, results: notes.map(proposalSummary) };
		},
	);

	readTool(
		"get_proposal",
		"Get Proposal",
		"One pending proposal by id or short ref (#d964db): the original input, the proposal text, the parsed records, and for every record the proposed value next to the current graph value (null when the record is new). Use it to review or summarize a proposal for the user. Reviewing never approves.",
		{
			ref: z.string().describe("Proposal id (hitl:...) or short ref such as #d964db."),
		},
		async ({ ref }) => {
			const { proposal, changes } = await hitlService.getProposalReview({ ref });
			return { ref: hitlShortRef(proposal.id), verified: false, proposal, changes };
		},
	);
}

export function registerReviewDecisionTools({ services, registerTool }: ToolContext): void {
	const { hitlService } = services;

	registerTool(
		"approve_proposal",
		DECISION_TOOL,
		"Approve Proposal",
		"Applies a pending proposal to the knowledge graph, exactly like Approve in the HITL UI: type suggestions in it become approved schema types, and the proposal is removed. Use it only when the user explicitly asks to approve this proposal; review it with get_proposal first. Optionally approve edited records instead of the stored ones.",
		{
			ref: z.string().describe("Proposal id (hitl:...) or short ref such as #d964db."),
			reviewer: z.string().min(1).describe("The person approving (the user)."),
			records: z.string().optional().describe(`Edited records to approve instead of the stored ones: ${RECORD_BLOCK}.`),
		},
		async ({ ref, reviewer, records }) => {
			const noteId = await hitlService.resolveRef(ref);
			const { storedGraph } = await hitlService.approve({ noteId, reviewedBy: reviewer, llmResponse: records });
			console.error(`[mcp] Approved ${hitlShortRef(noteId)} (${noteId}) for ${reviewer}.`);
			return {
				status: "approved",
				ref: hitlShortRef(noteId),
				id: noteId,
				reviewer,
				nodeIds: storedGraph.nodes.map((node) => node.id),
				relationIds: storedGraph.relations.map((relation) => relation.id),
				deletedNodeIds: storedGraph.deletedNodeIds,
				deletedRelationIds: storedGraph.deletedRelationIds,
			};
		},
	);

	registerTool(
		"reject_proposal",
		DECISION_TOOL,
		"Reject Proposal",
		"Deletes a pending proposal without changing the graph, like Reject in the HITL UI. This cannot be undone. Use it only when the user explicitly asks to reject this proposal.",
		{
			ref: z.string().describe("Proposal id (hitl:...) or short ref such as #d964db."),
			reviewer: z.string().min(1).describe("The person rejecting (the user)."),
			reason: z.string().min(1).describe("Why it is rejected (logged; MindMesh keeps no proposal history yet)."),
		},
		async ({ ref, reviewer, reason }) => {
			const noteId = await hitlService.resolveRef(ref);
			await hitlService.reject({ noteId });
			console.error(`[mcp] Rejected ${hitlShortRef(noteId)} (${noteId}) for ${reviewer}: ${reason}`);
			return { status: "rejected", ref: hitlShortRef(noteId), id: noteId, reviewer, reason };
		},
	);
}

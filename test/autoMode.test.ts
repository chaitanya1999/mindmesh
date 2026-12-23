// Auto mode applies only clean creates and updates. Deletes, review signals and schema violations force a
// HITL proposal (reviewReasons()).
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { GraphPayload } from "../src/core/contracts/records.ts";
import type { Prompts } from "../src/core/prompts/promptRegistry.ts";
import { asTextLlm, createServicePrompts, hitlFor, ingestionWith, memoryProposals, pendingOf, storedFrom, type FakeGraph } from "./helpers/fakeServices.ts";

let prompts: Prompts;
let cleanUp: () => Promise<void>;
before(async () => {
	({ prompts, cleanUp } = await createServicePrompts());
});
after(() => cleanUp());

// An auto-mode ingestion whose model returns `extraction`; `calls.applied` records what reached the graph, and
// storedNote() reads the proposal stored instead, if any.
function autoModeService(extraction: FakeGraph, existingNodeIds: string[] = []) {
	const calls = { applied: null as GraphPayload | null };
	const proposals = memoryProposals();
	const autoService = ingestionWith({
		proposals,
		llmProvider: asTextLlm({
			async extractGraph() {
				return structuredClone(extraction);
			},
		}),
		graphStore: {
			async getExistingNodeIds(ids) {
				return ids.filter((id) => existingNodeIds.includes(id));
			},
			async expandFromNodes() {
				return { nodes: [], relations: [], truncated: false };
			},
			async applyGraph(graph) {
				calls.applied = graph;
				return storedFrom(graph);
			},
		},
		vectorStore: {
			async queryNodes() {
				return [];
			},
			async upsertGraphIndex() {},
		},
		prompts,
		ingestion: { mode: "auto", contextEnabled: true, contextTopK: 1, contextDepth: 1 },
	});
	const storedNote = async () => (await proposals.listNotes({ limit: 0 }))[0] ?? null;
	return { autoService, calls, storedNote };
}

describe("auto mode", () => {
	it("sends a payload with deletes to review and leaves the graph alone", async () => {
		const deletes = autoModeService({
			nodes: [{ name: "new_screen", label: "New Screen", type: "screen", description: "Newly captured screen." }],
			relations: [{ sourceName: "new_screen", targetName: "permit_api", relation: "uses", information: "during onboarding" }],
			nodeDeletes: [{ name: "old_screen" }],
			relationDeletes: [{ sourceName: "xyz_screen", targetName: "old_owner", relation: "owned_by" }],
			schemaSuggestions: { nodeTypes: [], relationshipTypes: [] },
		}, ["node:permit_api"]);
		const autoDeleteResult = pendingOf(await hitlFor(deletes.autoService).ingestText({ text: "Apply graph mutations.", source: "test" }));
		assert.equal(autoDeleteResult.status, "pending_hitl", "Auto mode must send a payload with deletes to HITL.");
		assert.ok(autoDeleteResult.reviewReasons.some((reason) => reason.includes("node delete")) && autoDeleteResult.reviewReasons.some((reason) => reason.includes("relation delete")), "Auto-mode review reasons should name the deletes.");
		assert.ok((await deletes.storedNote())?.llmResponse.includes("NODE_DELETE|old_screen"), "The forced proposal should keep the delete records.");
		assert.equal(deletes.calls.applied, null, "Auto mode must not touch the graph when deletes are present.");
	});

	it("sends an ambiguity to review", async () => {
		const ambiguousAuto = autoModeService({
			nodes: [{ name: "alice", label: "Alice", type: "person", description: "", metadata: "AMBIGUITY:multiple users match" }],
			relations: [],
		});
		const ambiguousAutoResult = pendingOf(await hitlFor(ambiguousAuto.autoService).ingestText({ text: "Alice joined.", source: "test" }));
		assert.ok(ambiguousAutoResult.status === "pending_hitl" && ambiguousAuto.calls.applied === null, "Auto mode must send an ambiguity to HITL.");
		assert.ok(ambiguousAutoResult.reviewReasons.some((reason) => reason.includes("ambiguity")), "Review reasons should name the ambiguity.");
	});

	it("sends a contradiction to review", async () => {
		const contradictionAuto = autoModeService({
			nodes: [],
			relations: [{ sourceName: "xyz_screen", targetName: "permit_api", relation: "uses", operation: "update", metadata: "CONTRADICTION:existing graph differs" }],
		}, ["node:xyz_screen", "node:permit_api"]);
		const contradictionAutoResult = pendingOf(await hitlFor(contradictionAuto.autoService).ingestText({ text: "XYZ does not use the permit API.", source: "test" }));
		assert.ok(contradictionAutoResult.status === "pending_hitl" && contradictionAuto.calls.applied === null, "Auto mode must send a contradiction to HITL.");
		assert.ok(contradictionAutoResult.reviewReasons.some((reason) => reason.includes("contradiction")), "Review reasons should name the contradiction.");
	});

	it("does not apply a create for a node that already exists", async () => {
		const convertedCreateAuto = autoModeService({
			nodes: [{ name: "xyz_screen", label: "XYZ Screen", type: "screen", description: "Guessed description.", operation: "create" }],
			relations: [],
		}, ["node:xyz_screen"]);
		const convertedCreateAutoResult = pendingOf(await hitlFor(convertedCreateAuto.autoService).ingestText({ text: "XYZ screen exists.", source: "test" }));
		assert.ok(convertedCreateAutoResult.status === "pending_hitl" && convertedCreateAuto.calls.applied === null, "Auto mode must not apply a create for a node that already exists.");
	});

	it("applies clean creates and updates", async () => {
		const cleanUpdateAuto = autoModeService({
			nodes: [{ name: "xyz_screen", label: "XYZ Screen", type: "screen", description: "New detail.", operation: "update" }],
			relations: [{ sourceName: "xyz_screen", targetName: "permit_api", relation: "uses", operation: "create" }],
		}, ["node:xyz_screen", "node:permit_api"]);
		const cleanUpdateAutoResult = await hitlFor(cleanUpdateAuto.autoService).ingestText({ text: "XYZ screen uses the permit API.", source: "test" });
		assert.ok(!("hitlNote" in cleanUpdateAutoResult) && (await cleanUpdateAuto.storedNote()) === null, "Auto mode should apply clean creates and updates.");
		assert.ok(cleanUpdateAuto.calls.applied?.nodes?.[0]?.id === "node:xyz_screen" && cleanUpdateAuto.calls.applied?.relations?.length === 1, "Clean auto-mode updates should reach the graph.");
	});

	it("sends schema violations to review and captures the unknown type as a suggestion", async () => {
		const forced = autoModeService({
			nodes: [{ name: "mystery_box", label: "Mystery Box", type: "hallucinated_widget", description: "" }],
			relations: [{ sourceName: "mystery_box", targetName: "permit_api", relation: "imagines", information: "" }],
			schemaSuggestions: { nodeTypes: [], relationshipTypes: [] },
		});
		const forcedHitlResult = pendingOf(await hitlFor(forced.autoService).ingestText({ text: "Mystery box imagines Permit API.", source: "test" }));
		assert.equal(forcedHitlResult.status, "pending_hitl", "Schema violations should force HITL even when ingestion mode is auto.");
		assert.ok(forcedHitlResult.schemaViolations.length >= 2, "Forced HITL result should expose schema violations.");
		assert.ok(forcedHitlResult.schemaSuggestions.nodeTypes.some((entry) => entry.name === "hallucinated_widget"), "Unknown node type should be captured as a schema suggestion.");
		assert.ok((await forced.storedNote())?.llmResponse.includes("hallucinated_widget"), "Forced HITL should store the violating payload for review.");
		assert.equal(forced.calls.applied, null, "Forced HITL should not apply graph mutations.");
	});
});

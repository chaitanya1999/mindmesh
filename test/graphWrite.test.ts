// GraphWriteService.applyPayload(), the path HITL approval uses: deletes and upserts in one graph call, vector
// sync, the VECTOR_SYNC_FAILED error, and the endpoint check before anything is written.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { GraphPayload, GraphSlice } from "../src/core/contracts/records.ts";
import { normalizeGraphPayload } from "../src/core/ingestion/graphPayload.ts";
import { extractCustomGraph } from "../src/core/ingestion/recordSyntax.ts";
import type { Prompts } from "../src/core/prompts/promptRegistry.ts";
import { PARSER_SCHEMA, SERVICE_SCHEMA, createServicePrompts, hitlFor, ingestionWith, quietLogger, storedFrom, type HttpError } from "./helpers/fakeServices.ts";

let prompts: Prompts;
let cleanUp: () => Promise<void>;
before(async () => {
	({ base: prompts, cleanUp } = await createServicePrompts());
});
after(() => cleanUp());

describe("applyPayload", () => {
	it("applies deletes and upserts in one graph call and syncs the vectors", async () => {
		const deletedRelations: string[] = [];
		const deletedNodes: string[] = [];
		const deletedVectorRelations: string[] = [];
		const deletedVectorNodes: string[] = [];
		const deletedVectorRelationsForNodes: string[] = [];
		let mutationApplyCalls = 0;
		let mutationUpsertGraph = null as GraphPayload | null;
		let mutationIndexedGraph = null as GraphSlice | null;
		const mutationService = ingestionWith({
			llmProvider: null,
			graphStore: {
				async getExistingNodeIds(ids) {
					// permit_api is an existing node that the relation references without a node record.
					return ids.filter((id) => id === "node:permit_api");
				},
				async applyGraph(graph) {
					mutationApplyCalls += 1;
					mutationUpsertGraph = graph;
					deletedRelations.push(...graph.relationDeletes.map((relationDelete) => relationDelete.id));
					deletedNodes.push(...graph.nodeDeletes.map((nodeDelete) => nodeDelete.id));
					return {
						nodes: graph.nodes,
						relations: graph.relations,
						deletedNodeIds: [...deletedNodes],
						// A node delete also detaches that node's relations.
						deletedRelationIds: [...deletedRelations, "rel:detached_from_node"],
					};
				},
			},
			vectorStore: {
				async deleteNodes(ids) {
					deletedVectorNodes.push(...ids);
				},
				async deleteRelations(ids) {
					deletedVectorRelations.push(...ids);
				},
				async deleteRelationsForNodes(ids) {
					deletedVectorRelationsForNodes.push(...ids);
				},
				async upsertGraphIndex(graph) {
					mutationIndexedGraph = graph;
				},
			},
			prompts,
		});
		const mutationResult = await hitlFor(mutationService).graphWriter.applyPayload(
			normalizeGraphPayload({
				nodes: [{ name: "new_screen", label: "New Screen", type: "screen", description: "Newly captured screen." }],
				relations: [{ sourceName: "new_screen", targetName: "permit_api", relation: "uses", information: "during onboarding" }],
				nodeDeletes: [{ name: "old_screen" }],
				relationDeletes: [{ sourceName: "xyz_screen", targetName: "old_owner", relation: "owned_by" }],
				schemaSuggestions: { nodeTypes: [], relationshipTypes: [] },
			}, { schema: SERVICE_SCHEMA }),
			{ debugLogger: quietLogger },
		);
		assert.equal(deletedRelations.length, 1, "Ingestion service should delete extracted relation deletes.");
		assert.equal(deletedNodes[0], "node:old_screen", "Ingestion service should delete extracted node deletes.");
		assert.equal(deletedVectorNodes[0], "node:old_screen", "Ingestion service should delete node vectors.");
		assert.ok(deletedVectorRelations.includes("rel:detached_from_node"), "Ingestion service should delete relation vectors detached by node deletion.");
		assert.equal(mutationUpsertGraph?.nodes?.[0]?.id, "node:new_screen", "Ingestion service should upsert mutation node records.");
		assert.equal(mutationIndexedGraph?.relations?.length, 1, "Ingestion service should index mutation relation upserts.");
		assert.equal(mutationResult.deletedNodeIds[0], "node:old_screen", "Ingestion result should expose deleted node IDs.");
		assert.equal(mutationApplyCalls, 1, "Deletes and upserts must go to the graph store in one applyGraph() call (one transaction).");
		assert.ok(deletedVectorRelationsForNodes.includes("node:old_screen"), "Relation vectors of a deleted node should be removed by their stored endpoints.");
	});

	it("reports a vector failure after the graph commit as VECTOR_SYNC_FAILED", async () => {
		const syncFailureService = ingestionWith({
			llmProvider: null,
			graphStore: {
				async getExistingNodeIds() {
					return [];
				},
				async applyGraph(graph) {
					return storedFrom(graph);
				},
			},
			vectorStore: {
				async upsertGraphIndex() {
					throw new Error("chroma down");
				},
			},
			prompts,
		});
		await assert.rejects(
			hitlFor(syncFailureService).graphWriter.applyPayload(
				normalizeGraphPayload(extractCustomGraph("NODE_CREATE|sync_screen|Sync Screen|screen|||"), { schema: PARSER_SCHEMA }),
				{ debugLogger: quietLogger },
			),
			(error: HttpError) => {
				assert.ok(error.code === "VECTOR_SYNC_FAILED" && error.status === 503 && error.expose === true, "A vector failure after commit should be a VECTOR_SYNC_FAILED error shown to the user.");
				assert.ok(error.message.includes("Graph changes were saved") && error.message.includes("chroma down") && error.message.includes("kg:reindex-vectors"), "The vector sync error should say the graph was saved, why sync failed, and how to repair.");
				return true;
			},
		);
	});

	it("rejects a relation to a missing node without touching the graph", async () => {
		let rejectedApplyTouchedGraph = false;
		const applyGuardService = ingestionWith({
			llmProvider: null,
			graphStore: {
				async getExistingNodeIds(ids) {
					return ids.filter((id) => id === "node:booking_screen" || id === "node:permit_api");
				},
				async applyGraph() {
					rejectedApplyTouchedGraph = true;
					return storedFrom({ nodes: [], relations: [] });
				},
			},
			vectorStore: {},
			prompts,
		});
		const typoPayload = normalizeGraphPayload(extractCustomGraph("RELATION_CREATE|booking_scren|permit_api|uses||||"), { schema: PARSER_SCHEMA });
		await assert.rejects(
			hitlFor(applyGuardService).graphWriter.applyPayload(typoPayload, { debugLogger: quietLogger }),
			(error: HttpError) => error.status === 400 && error.message.includes("does not exist"),
			"The graph writer must reject a relation to a missing node.",
		);
		assert.equal(rejectedApplyTouchedGraph, false, "A rejected apply must not touch the graph.");
	});
});

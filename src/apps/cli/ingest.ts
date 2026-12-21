// @ts-nocheck
import { getConfig, describeRuntime } from "../../core/config.ts";
import { readInput } from "./readInput.ts";
import { createMindMesh } from "../../bootstrap/createMindMesh.ts";

const FALLBACK_TEXT = "Booking Screen uses Permit Verification API. Permit Verification API validates customer permits for onboarding.";

async function main() {
	const input = await readInput({
		argv: process.argv.slice(2),
		fallback: FALLBACK_TEXT,
		prompt: "Text to ingest: ",
	});
	const config = getConfig();
	const services = await createMindMesh(config, { llmProviderName: input.options.provider });

	try {
		const graph = await services.hitlService.ingestText({
			text: input.text,
			source: input.source,
			userName: config.ingestion.hitlDefaultUserName || "cli-user",
			scope: input.options.scope || "",
		});

		console.log(graph.status === "pending_hitl"
			? "MindMesh ingestion proposal stored for HITL review."
			: "MindMesh ingestion complete.");
		console.log(JSON.stringify({
			...describeRuntime(config),
			llmProvider: input.options.provider || config.llm.provider,
			inputSource: input.source,
			status: graph.status || "applied",
			applied: graph.applied ?? true,
			hitlNoteId: graph.hitlNote?.id,
			nodes: graph.nodes.length,
			relations: graph.relations.length,
			nodeDeletes: graph.nodeDeletes?.length ?? 0,
			relationDeletes: graph.relationDeletes?.length ?? 0,
			deletedNodeIds: graph.deletedNodeIds ?? [],
			deletedRelationIds: graph.deletedRelationIds ?? [],
			schemaSuggestions: {
				nodeTypes: graph.schemaSuggestions?.nodeTypes?.length ?? 0,
				relationshipTypes: graph.schemaSuggestions?.relationshipTypes?.length ?? 0,
			},
			schemaWarnings: graph.schemaWarnings?.length ?? 0,
		}, null, 2));

		console.log("\nExtracted nodes:");
		for (const node of graph.nodes) {
			console.log(`- ${node.id} | ${node.label} | ${node.name} | ${node.type}`);
		}

		console.log("\nExtracted relations:");
		for (const relation of graph.relations) {
			console.log(`- ${relation.id} | ${relation.sourceId} -[${relation.relation}]-> ${relation.targetId}`);
		}

		if (graph.schemaWarnings?.length > 0) {
			console.log("\nSchema warnings:");
			for (const warning of graph.schemaWarnings) {
				console.log(`- ${warning}`);
			}
		}

		const suggestedNodeTypes = graph.schemaSuggestions?.nodeTypes ?? [];
		const suggestedRelationshipTypes = graph.schemaSuggestions?.relationshipTypes ?? [];
		if (suggestedNodeTypes.length > 0 || suggestedRelationshipTypes.length > 0) {
			console.log("\nSchema suggestions:");
			for (const suggestion of suggestedNodeTypes) {
				console.log(`- node type ${suggestion.name}: ${suggestion.description}${suggestion.reason ? ` (${suggestion.reason})` : ""}`);
			}
			for (const suggestion of suggestedRelationshipTypes) {
				console.log(`- relationship type ${suggestion.name}: ${suggestion.description}${suggestion.reason ? ` (${suggestion.reason})` : ""}`);
			}
		}
	} finally {
		await services.close();
	}
}

main().catch((error) => {
	console.error("MindMesh ingestion failed.");
	console.error(error.message);
	process.exit(1);
});

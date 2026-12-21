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
	const services = await createMindMesh(config, { llmProviderName: input.options.provider ?? undefined });

	try {
		const graph = await services.hitlService.ingestText({
			text: input.text,
			source: input.source,
			userName: config.ingestion?.hitlDefaultUserName || "cli-user",
			scope: input.options.scope || "",
		});
		// A proposal stored for review, or null when the records were applied.
		const pending = "hitlNote" in graph ? graph : null;
		const schemaSuggestions = pending?.schemaSuggestions;
		const schemaWarnings = pending?.schemaWarnings ?? [];

		console.log(pending
			? "MindMesh ingestion proposal stored for HITL review."
			: "MindMesh ingestion complete.");
		console.log(JSON.stringify({
			...describeRuntime(config),
			llmProvider: input.options.provider || config.llm.provider,
			inputSource: input.source,
			status: pending?.status ?? "applied",
			applied: !pending,
			hitlNoteId: pending?.hitlNote.id,
			nodes: graph.nodes.length,
			relations: graph.relations.length,
			nodeDeletes: graph.nodeDeletes?.length ?? 0,
			relationDeletes: graph.relationDeletes?.length ?? 0,
			deletedNodeIds: graph.deletedNodeIds ?? [],
			deletedRelationIds: graph.deletedRelationIds ?? [],
			schemaSuggestions: {
				nodeTypes: schemaSuggestions?.nodeTypes.length ?? 0,
				relationshipTypes: schemaSuggestions?.relationshipTypes.length ?? 0,
			},
			schemaWarnings: schemaWarnings.length,
		}, null, 2));

		console.log("\nExtracted nodes:");
		for (const node of graph.nodes) {
			console.log(`- ${node.id} | ${node.label} | ${node.name} | ${node.type}`);
		}

		console.log("\nExtracted relations:");
		for (const relation of graph.relations) {
			console.log(`- ${relation.id} | ${relation.sourceId} -[${relation.relation}]-> ${relation.targetId}`);
		}

		if (schemaWarnings.length > 0) {
			console.log("\nSchema warnings:");
			for (const warning of schemaWarnings) {
				console.log(`- ${warning}`);
			}
		}

		const suggestedNodeTypes = schemaSuggestions?.nodeTypes ?? [];
		const suggestedRelationshipTypes = schemaSuggestions?.relationshipTypes ?? [];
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

main().catch((error: unknown) => {
	console.error("MindMesh ingestion failed.");
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(1);
});

#!/usr/bin/env node

import { getConfig, describeRuntime } from "../../core/config.ts";
import { createMindMesh } from "../../bootstrap/createMindMesh.ts";
import { requireCapability } from "../../core/capabilities.ts";

function parseLimit(argv: string[]): number {
	const limitIndex = argv.findIndex((arg) => arg === "--limit" || arg === "-l");
	if (limitIndex === -1) {
		return 5000;
	}

	return Math.max(1, Math.min(Number(argv[limitIndex + 1]) || 5000, 10000));
}

async function main() {
	const config = getConfig();
	const services = await createMindMesh(config, { withLlm: false });
	const argv = process.argv.slice(2);
	// --fresh empties the node and relation collections first, so vectors of items deleted in Neo4j disappear too.
	const fresh = argv.includes("--fresh");

	try {
		requireCapability(services.capabilities, "vectorSearch");
		const result = await services.graphWriteService.reindexVectors({ fresh, limit: parseLimit(argv) });
		// The proposal index is rebuilt from the app data store, emptied first with --fresh.
		const proposalIndex = await services.proposalStorage.rebuildIndex({ fresh });

		console.log(fresh ? "Cleared and reindexed graph vectors and the proposal index." : "Reindexed graph vectors and the proposal index.");
		console.log(JSON.stringify({
			...describeRuntime(config),
			...result,
			clearedCollections: [...result.clearedCollections, ...proposalIndex.clearedCollections],
			proposals: proposalIndex.proposals,
		}, null, 2));
	} finally {
		await services.close();
	}
}

main().catch((error) => {
	console.error(error);
	process.exit(1);
});

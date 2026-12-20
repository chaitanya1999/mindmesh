// @ts-nocheck
import { importOptional } from "../../shared/modules.ts";

// Loads the Neo4j store (and with it neo4j-driver) only when Neo4j is the configured graph provider.
export async function createGraphStore(config) {
	if (config.graph.provider === "neo4j") {
		const { Neo4jGraphStore } = await importOptional(() => import("./neo4jGraphStore.ts"), { packageName: "neo4j-driver", usedFor: "The Neo4j graph store" });
		return new Neo4jGraphStore(config.graph.neo4j);
	}

	throw new Error(`Unsupported graph provider: ${config.graph.provider}`);
}

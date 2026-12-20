import type { MindMeshConfig } from "../../core/contracts/config.ts";
import type { GraphStore } from "../../core/contracts/stores.ts";
import { importOptional } from "../../shared/modules.ts";

// Loads the Neo4j store (and with it neo4j-driver) only when Neo4j is the configured graph provider.
export async function createGraphStore(config: MindMeshConfig): Promise<GraphStore> {
	if (config.graph.provider === "neo4j" && config.graph.neo4j) {
		const { Neo4jGraphStore } = await importOptional(() => import("./neo4jGraphStore.ts"), { packageName: "neo4j-driver", usedFor: "The Neo4j graph store" });
		return new Neo4jGraphStore(config.graph.neo4j);
	}

	throw new Error(config.graph.provider === "neo4j" ? "Missing graph.neo4j settings in config.json." : `Unsupported graph provider: ${config.graph.provider}`);
}

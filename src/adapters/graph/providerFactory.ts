import type { MindMeshConfig } from "../../core/contracts/config.ts";
import type { GraphStore } from "../../core/contracts/stores.ts";
import { importOptional } from "../../shared/modules.ts";
import { sqlitePath } from "../sqlite/providerFactory.ts";

// Loads only the configured graph store: Neo4j (needs neo4j-driver and a server) or SQLite (built into Node, one file).
// A relative graph.sqlite.path resolves against `baseDir` (the repository root), like appData.sqlite.path.
export async function createGraphStore(config: MindMeshConfig, { baseDir }: { baseDir: string }): Promise<GraphStore> {
	const { provider, neo4j, sqlite } = config.graph;

	if (provider === "neo4j") {
		if (!neo4j) {
			throw new Error("Missing graph.neo4j settings in config.json.");
		}
		const { Neo4jGraphStore } = await importOptional(() => import("../neo4j/neo4jGraphStore.ts"), { packageName: "neo4j-driver", usedFor: "The Neo4j graph store" });
		return new Neo4jGraphStore(neo4j);
	}

	if (provider === "sqlite") {
		const filePath = sqlitePath(sqlite?.path, baseDir);
		// Each database counts its own schema version, so two of them cannot share a file.
		if (filePath && filePath !== ":memory:" && filePath === sqlitePath(config.appData?.sqlite?.path, baseDir)) {
			throw new Error("graph.sqlite.path and appData.sqlite.path in config.json name the same file; the graph needs its own (for example data/graph/graph.db).");
		}
		const { SqliteGraphStore } = await import("../sqlite/sqliteGraphStore.ts");
		return new SqliteGraphStore(filePath, { textSearch: config.search?.bm25 !== false });
	}

	throw new Error(`Unsupported graph provider: ${provider}`);
}

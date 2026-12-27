import path from "node:path";
import type { AppDataStore } from "../../core/contracts/appData.ts";
import type { MindMeshConfig } from "../../core/contracts/config.ts";

// Loads the SQLite app data store only when SQLite is the configured app data provider. A relative
// appData.sqlite.path resolves against `baseDir` (the repository root), not the working directory, so every
// process that reads the same config opens the same file wherever it was started.
export async function createAppDataStore(config: MindMeshConfig, { baseDir }: { baseDir: string }): Promise<AppDataStore> {
	const provider = config.appData?.provider;
	if (provider === "sqlite") {
		const { SqliteAppDataStore } = await import("./sqliteAppDataStore.ts");
		const configured = config.appData?.sqlite?.path ?? "";
		const filePath = configured && configured !== ":memory:" ? path.resolve(baseDir, configured) : configured;
		return new SqliteAppDataStore(filePath, { textSearch: config.search?.bm25 !== false });
	}

	throw new Error(provider
		? `Unsupported app data provider: ${provider}`
		: "Missing appData settings in config.json: set appData.provider to \"sqlite\" and appData.sqlite.path (see config.example.json).");
}

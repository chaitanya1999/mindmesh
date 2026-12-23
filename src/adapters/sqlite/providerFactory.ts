import type { AppDataStore } from "../../core/contracts/appData.ts";
import type { MindMeshConfig } from "../../core/contracts/config.ts";

// Loads the SQLite app data store only when SQLite is the configured app data provider.
export async function createAppDataStore(config: MindMeshConfig): Promise<AppDataStore> {
	const provider = config.appData?.provider;
	if (provider === "sqlite") {
		const { SqliteAppDataStore } = await import("./sqliteAppDataStore.ts");
		return new SqliteAppDataStore(config.appData?.sqlite?.path ?? "");
	}

	throw new Error(provider
		? `Unsupported app data provider: ${provider}`
		: "Missing appData settings in config.json: set appData.provider to \"sqlite\" and appData.sqlite.path (see config.example.json).");
}

import { getConfig, describeRuntime } from "../../core/config.ts";
import { createChromaMaintenanceStore } from "../../bootstrap/createMindMesh.ts";

function parseArgs(argv: string[]): { yes: boolean; reset: boolean; deleteDatabases: boolean } {
	return {
		yes: argv.includes("--yes"),
		reset: argv.includes("--reset"),
		deleteDatabases: argv.includes("--delete-databases"),
	};
}

async function main() {
	const options = parseArgs(process.argv.slice(2));
	const config = getConfig();

	console.log("MindMesh Chroma clear");
	console.log(JSON.stringify({
		...describeRuntime(config),
		mode: options.deleteDatabases ? "delete-databases" : options.reset ? "reset" : "collections",
	}, null, 2));

	if (config.vector.provider !== "chroma") {
		console.log("");
		console.log(`This command clears Chroma; the configured vector provider is "${config.vector.provider}".`);
		process.exitCode = 1;
		return;
	}

	if (!options.yes) {
		console.log("");
		console.log("Refusing to clear Chroma without --yes.");
		console.log("Use one of:");
		console.log("  npm run kg:clear-chroma -- --yes");
		console.log("  npm run kg:clear-chroma -- --yes --reset");
		console.log("  npm run kg:clear-chroma -- --yes --delete-databases");
		process.exitCode = 1;
		return;
	}

	// Only the Chroma settings are read, so this recovery command works when other settings are broken.
	const store = await createChromaMaintenanceStore(config);
	const { tenant, database, nodeCollection, relationCollection } = store.config;

	if (options.deleteDatabases) {
		const { deletedDatabases, emptiedCollections } = await store.deleteOtherDatabases();
		deletedDatabases.forEach((name) => console.log(`Deleted database ${tenant}/${name}`));
		emptiedCollections.forEach((name) => console.log(`Deleted collection ${tenant}/${database}/${name}`));
		console.log(`Chroma databases cleared for tenant ${tenant}. Kept/recreated ${database}.`);
		return;
	}

	if (options.reset) {
		await store.resetServer();
		console.log("Chroma reset complete.");
		console.log(`Ensured ${tenant}/${database} exists for the application.`);
		return;
	}

	// The configured collections: node and relation vectors and the proposal index, all rebuildable by
	// kg:reindex-vectors (the proposals themselves live in the app data store).
	const names = [nodeCollection, relationCollection, store.proposalCollectionName()];
	const deleted = await store.deleteCollections(names);
	for (const name of names) {
		console.log(deleted.includes(name) ? `Deleted collection ${name}` : `Collection ${name} did not exist; skipped.`);
	}
	console.log(`Chroma configured collections clear complete. Deleted ${deleted.length} collection(s).`);
}

main().catch((error: unknown) => {
	console.error("MindMesh Chroma clear failed.");
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(1);
});

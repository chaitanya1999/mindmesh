// @ts-nocheck
import { getConfig, describeRuntime } from "../../core/config.ts";
import { createMindMesh } from "../../bootstrap/createMindMesh.ts";

function parseArgs(argv) {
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

	const services = await createMindMesh(config, { withLlm: false });
	const { tenant, database } = config.vector.chroma;

	try {
		if (options.deleteDatabases) {
			const { deletedDatabases, emptiedCollections } = await services.vectorStore.deleteOtherDatabases();
			deletedDatabases.forEach((name) => console.log(`Deleted database ${tenant}/${name}`));
			emptiedCollections.forEach((name) => console.log(`Deleted collection ${tenant}/${database}/${name}`));
			console.log(`Chroma databases cleared for tenant ${tenant}. Kept/recreated ${database}.`);
			return;
		}

		if (options.reset) {
			await services.vectorStore.resetServer();
			console.log("Chroma reset complete.");
			console.log(`Ensured ${tenant}/${database} exists for the application.`);
			return;
		}

		// The configured collections: node and relation vectors (rebuildable) and the HITL proposals (not rebuildable).
		const { clearedCollections: vectorCollections } = await services.graphWriteService.clearGraphVectors();
		const { clearedCollections: proposalCollections } = await services.hitlService.clearAllProposals();
		const deleted = [...vectorCollections, ...proposalCollections];
		deleted.forEach((name) => console.log(`Deleted collection ${name}`));
		console.log(`Chroma configured collections clear complete. Deleted ${deleted.length} collection(s).`);
	} finally {
		await services.close();
	}
}

main().catch((error) => {
	console.error("MindMesh Chroma clear failed.");
	console.error(error.message);
	process.exit(1);
});

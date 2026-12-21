// @ts-nocheck
import { getConfig, describeRuntime } from "../../core/config.ts";
import { createGraphStore } from "../../adapters/neo4j/providerFactory.ts";
import { createVectorStore } from "../../adapters/chroma/providerFactory.ts";

async function runCheck(name, check) {
	try {
		await check();
		console.log(`[PASS] ${name}`);
		return true;
	} catch (error) {
		console.log(`[FAIL] ${name}`);
		console.log(`       ${error.message}`);
		return false;
	}
}

async function main() {
	const config = getConfig();
	const graphStore = await createGraphStore(config);
	const vectorStore = await createVectorStore(config);

	console.log("MindMesh database connection test");
	console.log(JSON.stringify(describeRuntime(config), null, 2));
	console.log("");

	try {
		const results = [];
		results.push(await runCheck("Neo4j connectivity", () => graphStore.verifyConnectivity()));
		results.push(await runCheck("Neo4j write/read/delete smoke test", () => graphStore.smokeTest()));
		results.push(await runCheck("Chroma connectivity", () => vectorStore.verifyConnectivity()));
		results.push(await runCheck("Chroma collection add/query smoke test", () => vectorStore.smokeTest()));

		if (results.some((result) => !result)) {
			process.exitCode = 1;
		}
	} finally {
		await graphStore.close();
	}
}

main().catch((error) => {
	console.error("MindMesh database test failed.");
	console.error(error.message);
	process.exit(1);
});

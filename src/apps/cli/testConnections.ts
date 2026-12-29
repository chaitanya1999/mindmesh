import { getConfig, describeRuntime, PROJECT_ROOT } from "../../core/config.ts";
import { createGraphStore } from "../../adapters/graph/providerFactory.ts";
import { createVectorStore } from "../../adapters/chroma/providerFactory.ts";

// The graph and vector stores each have a write/read smoke test outside the store contracts.
function smokeTest(store: object, name: string): Promise<unknown> {
	const { smokeTest: run } = store as { smokeTest?: () => Promise<unknown> };
	if (typeof run !== "function") {
		throw new Error(`The configured ${name} store has no smoke test.`);
	}
	return run.call(store);
}

async function runCheck(name: string, check: () => Promise<unknown>): Promise<boolean> {
	try {
		await check();
		console.log(`[PASS] ${name}`);
		return true;
	} catch (error) {
		console.log(`[FAIL] ${name}`);
		console.log(`       ${error instanceof Error ? error.message : String(error)}`);
		return false;
	}
}

async function main() {
	const config = getConfig();
	const graphStore = await createGraphStore(config, { baseDir: PROJECT_ROOT });
	const vectorStore = await createVectorStore(config);

	console.log("MindMesh database connection test");
	console.log(JSON.stringify(describeRuntime(config), null, 2));
	console.log("");

	try {
		const results: boolean[] = [];
		results.push(await runCheck(`Graph store connectivity (${config.graph.provider})`, () => graphStore.verifyConnectivity()));
		results.push(await runCheck("Graph store write/read/delete smoke test", () => smokeTest(graphStore, "graph")));
		if (config.search?.vector === false) {
			console.log("[SKIP] Chroma: the search by meaning is switched off (search.vector in config.json)");
		} else {
			results.push(await runCheck("Chroma connectivity", () => vectorStore.verifyConnectivity()));
			results.push(await runCheck("Chroma collection add/query smoke test", () => smokeTest(vectorStore, "vector")));
		}

		if (results.some((result) => !result)) {
			process.exitCode = 1;
		}
	} finally {
		await graphStore.close();
	}
}

main().catch((error: unknown) => {
	console.error("MindMesh database test failed.");
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(1);
});

import { getConfig, describeRuntime } from "../../core/config.ts";
import { parseArgs } from "./readInput.ts";
import { createLlmProvider } from "../../adapters/llm/providerFactory.ts";
import { buildExtractionPrompt, loadPrompts } from "../../core/prompts/promptRegistry.ts";
import { normalizeGraphPayload } from "../../core/ingestion/graphPayload.ts";
import { extractGraph } from "../../core/llm/llmRequests.ts";

const SAMPLE_TEXT = "Booking Screen uses Permit Verification API. Permit Verification API validates customer permits during onboarding.";

async function runCheck<Result>(name: string, check: () => Promise<Result>): Promise<Result | null> {
	try {
		const result = await check();
		console.log(`[PASS] ${name}`);
		return result;
	} catch (error) {
		console.log(`[FAIL] ${name}`);
		console.log(`       ${error instanceof Error ? error.message : String(error)}`);
		process.exitCode = 1;
		return null;
	}
}

async function main() {
	const args = parseArgs(process.argv.slice(2));
	const config = getConfig();
	const providerName = args.provider || config.llm.provider;
	const llmProvider = await createLlmProvider(config, providerName ?? undefined);
	const prompts = loadPrompts(config);

	console.log("MindMesh LLM provider test");
	console.log(JSON.stringify({
		...describeRuntime(config),
		llmProvider: providerName,
	}, null, 2));
	console.log("");

	const generation = await runCheck("LLM text generation", () =>
		llmProvider.generateText({
			systemPrompt: "You are a concise test assistant.",
			prompt: "Reply with exactly one short sentence confirming you are reachable.",
		}),
	);

	if (generation) {
		console.log(`       ${generation.trim().slice(0, 240)}`);
	}

	const extracted = await runCheck("LLM graph extraction", async () => {
		const text = args.textParts.join(" ").trim() || SAMPLE_TEXT;
		const { graph } = await extractGraph(llmProvider, {
			text,
			systemPrompt: buildExtractionPrompt(prompts.extractionSystemTemplate, {
				graphSchema: prompts.graphSchema,
				existingGraphContext: "No existing graph context was retrieved.",
				userInput: text,
			}),
			prompt: "",
		});
		return normalizeGraphPayload(graph, {
			schema: prompts.graphSchema,
		});
	});

	if (extracted) {
		console.log(`       nodes=${extracted.nodes.length}, relations=${extracted.relations.length}`);
		for (const node of extracted.nodes.slice(0, 5)) {
			console.log(`       node: ${node.id} | ${node.label} | ${node.name}`);
		}
		for (const relation of extracted.relations.slice(0, 5)) {
			console.log(`       relation: ${relation.sourceId} -[${relation.relation}]-> ${relation.targetId}`);
		}
	}
}

main().catch((error: unknown) => {
	console.error("MindMesh LLM test failed.");
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(1);
});

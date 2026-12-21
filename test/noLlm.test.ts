// Without an LLM provider (the MCP server never creates one), the steps that need the model answer 501 with a
// message that says so, instead of a TypeError from a null provider.
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { IngestionService } from "../src/core/ingestion/ingestionService.ts";
import { HybridRagService } from "../src/core/rag/hybridRagService.ts";
import { createTestServices } from "./helpers/testServices.ts";

describe("without an LLM provider", async () => {
	const services = await createTestServices();
	after(() => services.cleanUp());

	const refusal = (pattern: RegExp) => (error: { status?: number; expose?: boolean; message: string }) =>
		error.status === 501 && error.expose === true && pattern.test(error.message);

	it("extraction answers 501", async () => {
		const ingestion = new IngestionService({ ...services.ingestionService, llmProvider: null });
		await assert.rejects(
			ingestion.extractGraphWithRawResponse({ text: "The booking screen uses the permit API.", extractionPrompt: "SYSTEM" }),
			refusal(/Extraction needs an LLM provider/),
		);
	});

	it("Ask answers 501, while retrieval without the model still works", async () => {
		const rag = new HybridRagService({ ...services.ragService, llmProvider: null });
		await assert.rejects(rag.answer({ query: "What uses the permit API?" }), refusal(/Ask needs an LLM provider/));
		const retrieved = await rag.retrieveContext({ query: "What uses the permit API?" });
		assert.equal(retrieved.query, "What uses the permit API?");
	});
});

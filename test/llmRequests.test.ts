import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { DebugLogger, LlmProvider, TextRequest } from "../src/core/contracts/providers.ts";
import { extractGraph, generateAnswer } from "../src/core/llm/llmRequests.ts";

// A text-only LLM that records every request and returns a fixed text.
function recordingLlm(response: string): LlmProvider & { requests: TextRequest[] } {
	const requests: TextRequest[] = [];
	return {
		requests,
		async generateText(request: TextRequest) {
			requests.push(request);
			return response;
		},
	};
}

function recordingLogger(): DebugLogger & { sections: Array<[string, unknown]> } {
	const sections: Array<[string, unknown]> = [];
	return {
		enabled: true,
		path: null,
		sections,
		log() {},
		section: (title: string, body: unknown) => { sections.push([title, body]); },
		json() {},
	};
}

const RECORDS = ["<start#$#$>", "NODE_CREATE|booking_screen|Booking Screen|screen|||", "</end#$#$>"].join("\n");

describe("extractGraph", () => {
	it("sends the system prompt and parses the records out of the response", async () => {
		const llm = recordingLlm(RECORDS);
		const logger = recordingLogger();
		const result = await extractGraph(llm, { text: "input", systemPrompt: "SYSTEM", prompt: "", debugLogger: logger });

		assert.equal(llm.requests.length, 1);
		assert.equal(llm.requests[0]?.systemPrompt, "SYSTEM");
		assert.equal(llm.requests[0]?.prompt, "", "an empty prompt is sent as it is");
		assert.equal(llm.requests[0]?.debugLogger, logger, "the logger reaches providers that log requests");
		assert.equal(result.rawResponse, RECORDS);
		assert.deepEqual(result.graph.nodes.map((node: { name: string }) => node.name), ["booking_screen"]);
		assert.deepEqual(logger.sections, [["Raw LLM Extraction Response", RECORDS]]);
	});

	it("builds a plain extraction prompt when none is given", async () => {
		const llm = recordingLlm(RECORDS);
		await extractGraph(llm, { text: "Booking Screen uses Permit API.", systemPrompt: "SYSTEM" });
		assert.equal(llm.requests[0]?.prompt, "Extract graph data from this text:\n\nBooking Screen uses Permit API.");
	});
});

describe("generateAnswer", () => {
	it("sends the rendered prompt and logs the answer", async () => {
		const llm = recordingLlm("The answer.");
		const logger = recordingLogger();
		const answer = await generateAnswer(llm, { systemPrompt: "ANSWER SYSTEM", prompt: "RENDERED", debugLogger: logger });

		assert.equal(answer, "The answer.");
		assert.deepEqual(llm.requests, [{ systemPrompt: "ANSWER SYSTEM", prompt: "RENDERED" }]);
		assert.deepEqual(logger.sections, [["Raw LLM Answer Response", "The answer."]]);
	});

	it("builds a context and question prompt when none is given", async () => {
		const llm = recordingLlm("ok");
		await generateAnswer(llm, { systemPrompt: "S", context: "CTX", query: "Q?" });
		assert.equal(llm.requests[0]?.prompt, "Graph context:\nCTX\n\nQuestion: Q?\n\nAnswer:");
	});
});

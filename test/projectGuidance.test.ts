// Project guidance (schema `projectGuidance`): the prompt files stay generic, and the project's own prose reaches the
// extraction and answer prompts through {{PROJECT_GUIDANCE}}, read from the schema file at call time.
import assert from "node:assert/strict";
import fs from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import { buildAnswerSystemPrompt, buildExtractionPrompt } from "../src/core/prompts/promptRegistry.ts";
import { formatProjectGuidance } from "../src/core/schema/graphSchema.ts";
import { createApp } from "../src/apps/api/server.ts";
import { TEST_SCHEMA, createTestServices, node, records, startHttp } from "./helpers/testServices.ts";
import type { TestHttp } from "./helpers/testServices.ts";

const GUIDANCE = ["The project is a made-up field-service app.", "Business units are service trades."];
const GUIDED_SCHEMA = { ...TEST_SCHEMA, projectGuidance: GUIDANCE };

const services = await createTestServices({ mode: "hitl" });
const writeSchema = (schema: object) => fs.writeFileSync(services.schemaPath, `${JSON.stringify(schema, null, "\t")}\n`);
let http: TestHttp;

before(async () => {
	http = await startHttp(createApp(services));
});
after(async () => {
	await http.close();
	services.cleanUp();
});
beforeEach(() => {
	services.reset();
	writeSchema(GUIDED_SCHEMA);
});

describe("Project guidance from the schema", () => {
	it("formats lines as bullets, accepts a single string, and says when there is none", () => {
		assert.equal(formatProjectGuidance(GUIDED_SCHEMA), "- The project is a made-up field-service app.\n- Business units are service trades.");
		assert.equal(formatProjectGuidance({ projectGuidance: "  One line.  " }), "- One line.");
		assert.equal(formatProjectGuidance({ projectGuidance: ["", "  "] }), "- No project description is given.");
		assert.equal(formatProjectGuidance(TEST_SCHEMA), "- No project description is given.");
	});

	it("fills the placeholder in both prompt files and leaves no placeholder behind", () => {
		const extraction = buildExtractionPrompt(fs.readFileSync("prompts/extraction-system-custom.md", "utf8"), { graphSchema: { ...GUIDED_SCHEMA, path: services.schemaPath } });
		const answer = buildAnswerSystemPrompt(fs.readFileSync("prompts/answer-system.md", "utf8"), { ...GUIDED_SCHEMA, path: services.schemaPath });
		for (const prompt of [extraction, answer]) {
			assert.match(prompt, /PROJECT:\r?\n- The project is a made-up field-service app\.\r?\n- Business units are service trades\./);
			assert.doesNotMatch(prompt, /\{\{PROJECT_GUIDANCE\}\}/);
		}
	});

	it("reaches the web ingest and the MCP-facing extraction prompt from the current schema file", async () => {
		services.llmProvider.nextResponse = records("NODE_CREATE|a_screen|A|screen|||");
		await http.post("/api/ingest", { text: "A screen.", userName: "author" });
		assert.match(services.llmProvider.requests[0].systemPrompt, /- The project is a made-up field-service app\./);

		writeSchema({ ...TEST_SCHEMA, projectGuidance: ["Edited guidance."] });
		await http.post("/api/ingest", { text: "A screen again.", userName: "author" });
		assert.match(services.llmProvider.requests[1].systemPrompt, /- Edited guidance\./, "a schema edit applies without a restart");
	});

	it("reaches the Ask system prompt, rendered per question", async () => {
		services.graphStore.seed({ nodes: [node("a_screen", "screen", "A Screen")] });
		writeSchema({ ...TEST_SCHEMA, projectGuidance: ["Ask guidance."] });

		const response = await http.post("/api/ask", { text: "What is the A screen?" });

		assert.equal(response.status, 200);
		assert.match(services.llmProvider.requests.at(-1)!.systemPrompt, /PROJECT:\r?\n- Ask guidance\./);
	});

	it("survives a schema editor save", async () => {
		const { contentHash } = (await http.get("/api/schema")).body;
		const saved = await http.put("/api/schema", { schema: GUIDED_SCHEMA, expectedHash: contentHash });

		assert.equal(saved.status, 200);
		assert.deepEqual(services.readSchema().projectGuidance, GUIDANCE);
	});
});

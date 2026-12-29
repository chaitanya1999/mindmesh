// POST /api/ingest with uploaded files: the text of a PDF reaches the extraction (the PDF reader loads on the
// first upload), and other file kinds are refused.
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { createApp } from "../src/apps/api/server.ts";
import { pdfWithText } from "./helpers/documents.ts";
import { createTestServices, records, startHttp } from "./helpers/testServices.ts";
import type { JsonResponse, TestHttp } from "./helpers/testServices.ts";

const services = await createTestServices({ mode: "hitl" });
let http: TestHttp;

before(async () => {
	http = await startHttp(createApp(services));
});
after(async () => {
	await http.close();
	services.cleanUp();
});
beforeEach(() => services.reset());

async function upload(fileName: string, bytes: Buffer, type: string): Promise<JsonResponse> {
	const form = new FormData();
	form.append("userName", "tester");
	form.append("files", new Blob([bytes], { type }), fileName);
	const response = await fetch(`${http.baseUrl}/api/ingest`, { method: "POST", body: form });
	return { status: response.status, body: await response.json() };
}

describe("POST /api/ingest with an uploaded file", () => {
	it("extracts the text of a PDF and sends it to the extraction", async () => {
		services.llmProvider.nextResponse = records("NODE_CREATE|booking_screen|Booking Screen|screen|||");

		const response = await upload("notes.pdf", pdfWithText("The Booking screen calls the Permit API."), "application/pdf");

		assert.equal(response.status, 200, JSON.stringify(response.body));
		assert.match(services.llmProvider.requests.at(-1)!.systemPrompt, /The Booking screen calls the Permit API\./);
	});

	it("refuses file kinds it cannot read", async () => {
		const response = await upload("notes.txt", Buffer.from("plain text"), "text/plain");

		assert.equal(response.status, 400);
		assert.match(response.body.error, /Only PDF, DOCX, or DOC files can be uploaded/);
		assert.equal(services.llmProvider.requests.length, 0);
	});
});

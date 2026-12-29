import { createRequire } from "node:module";
import type { Request } from "express";
import multer from "multer";
import { httpError } from "../../shared/httpError.ts";
import { requireText } from "./routeSupport.ts";

// Ingest uploads: PDF, DOCX and DOC files read into text, joined with the typed text.

const MAX_INGEST_FILES = 10;
const MAX_INGEST_FILE_SIZE_BYTES = 25 * 1024 * 1024;
const SUPPORTED_INGEST_FILE_EXTENSIONS = new Set(["pdf", "docx", "doc"]);

type UploadedFile = Express.Multer.File;

const upload = multer({
	storage: multer.memoryStorage(),
	limits: {
		fileSize: MAX_INGEST_FILE_SIZE_BYTES,
		files: MAX_INGEST_FILES,
	},
	fileFilter(_req, file, callback) {
		if (SUPPORTED_INGEST_FILE_EXTENSIONS.has(fileExtension(file))) {
			callback(null, true);
			return;
		}

		callback(httpError("Only PDF, DOCX, or DOC files can be uploaded.", 400));
	},
});

// The multipart middleware of POST /api/ingest: files under `files` or `file`.
export const ingestUpload = upload.fields([
	{ name: "files", maxCount: MAX_INGEST_FILES },
	{ name: "file", maxCount: MAX_INGEST_FILES },
]);

function fileExtension(file: UploadedFile): string {
	return String(file?.originalname ?? "")
		.split(".")
		.pop()
		?.toLowerCase() ?? "";
}

function uploadedFiles(req: Request): UploadedFile[] {
	if (Array.isArray(req.files)) {
		return req.files;
	}

	if (req.files && typeof req.files === "object") {
		return Object.values(req.files).flat();
	}

	return [];
}

// pdf-parse draws with a native canvas package, which is missing in dist/ and where compiled code is blocked. Reading
// text draws nothing, but the reader creates one DOMMatrix while it loads and fails without it; an empty one is enough.
function allowPdfTextWithoutCanvas(): void {
	try {
		createRequire(import.meta.url)("@napi-rs/canvas");
	} catch {
		const globals = globalThis as { DOMMatrix?: unknown };
		globals.DOMMatrix ??= class DOMMatrix {};
	}
}

// The document readers load on the first upload of their kind, so the server starts even when one of them cannot load.
async function extractPdfText(file: UploadedFile): Promise<string> {
	allowPdfTextWithoutCanvas();
	const { PDFParse } = await import("pdf-parse");
	const parser = new PDFParse({ data: file.buffer });
	try {
		const result = await parser.getText();
		return result.text;
	} finally {
		await parser.destroy().catch(() => {});
	}
}

async function extractWordText(file: UploadedFile): Promise<string> {
	const extension = fileExtension(file);

	if (extension === "docx") {
		const { default: mammoth } = await import("mammoth");
		const result = await mammoth.extractRawText({ buffer: file.buffer });
		return result.value;
	}

	const { default: WordExtractor } = await import("word-extractor");
	const document = await new WordExtractor().extract(file.buffer);
	return document.getBody();
}

async function extractUploadedText(file: UploadedFile): Promise<string> {
	const extension = fileExtension(file);

	if (extension === "pdf") {
		return extractPdfText(file);
	}

	if (extension === "doc" || extension === "docx") {
		return extractWordText(file);
	}

	throw httpError("Only PDF, DOCX, or DOC files can be uploaded.", 400);
}

// The ingest text: the typed text plus the text of every uploaded file.
export async function buildIngestText(req: Request): Promise<string> {
	const text = String(req.body?.text ?? "").trim();
	const files = uploadedFiles(req);

	if (files.length === 0) {
		return requireText(req.body);
	}

	const extractedTexts = await Promise.all(files.map(async (file) => (
		String(await extractUploadedText(file) ?? "").trim()
	)));
	const combinedText = [text, ...extractedTexts]
		.filter(Boolean)
		.join("\n\n");

	if (!combinedText) {
		throw httpError("Uploaded files did not contain readable text.", 400);
	}

	return combinedText;
}

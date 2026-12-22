import type { GraphNode, GraphRelation, RelationDelete } from "../contracts/records.ts";
import { formatScope } from "../contracts/scope.ts";
import { graphNameFromId } from "../graph/graphIdentity.ts";
import type { ExtractedGraph, RawSuggestion } from "./graphPayload.ts";

// The pipe-delimited record syntax: one record per line between the block markers, fields escaped with
// backslashes. extractCustomGraph() reads what the model (or an agent) wrote; formatGraphRecords() writes the
// text stored on proposals and shown to reviewers.

export function splitPipelineFields(line: string): string[] {
	const parts: string[] = [];
	let current = "";
	for (let i = 0; i < line.length; i += 1) {
		const ch = line[i];

		if (ch === "\\" && i + 1 < line.length) {
			// keep escape sequences intact for decoding later
			current += ch + line[i + 1];
			i += 1;
			continue;
		}

		if (ch === "|") {
			parts.push(current.trim());
			current = "";
			continue;
		}

		current += ch;
	}

	parts.push(current.trim());
	return parts;
}

export function decodePipelineField(value: unknown): string {
	if (value === undefined || value === null) {
		return "";
	}

	const text = String(value);
	let decoded = "";

	for (let index = 0; index < text.length; index += 1) {
		const char = text[index];
		if (char !== "\\" || index + 1 >= text.length) {
			decoded += char;
			continue;
		}

		const escaped = text[index + 1];
		index += 1;

		if (escaped === "n") {
			decoded += "\n";
		} else if (escaped === "r") {
			decoded += "\r";
		} else if (escaped === "t") {
			decoded += "\t";
		} else if (escaped === "|") {
			decoded += "|";
		} else if (escaped === "\\") {
			decoded += "\\";
		} else {
			decoded += `\\${escaped}`;
		}
	}

	return decoded.trim();
}

export function encodePipelineField(value: unknown): string {
	if (value === undefined || value === null) {
		return "";
	}

	return String(value)
		.replace(/\\/g, "\\\\")
		.replace(/\|/g, "\\|")
		.replace(/\r/g, "\\r")
		.replace(/\n/g, "\\n")
		.replace(/\t/g, "\\t")
		.trim();
}

function stripFence(text: unknown): string {
	const raw = String(text ?? "").trim();
	const fencedMatch = raw.match(/```(?:graph|text)?\s*([\s\S]*?)```/i);
	return fencedMatch ? String(fencedMatch[1]).trim() : raw;
}

function isCustomGraphStartTag(line: string): boolean {
	return ["<start#$#$>", "start#$#$"].includes(String(line ?? "").trim().toLowerCase());
}

function isCustomGraphEndTag(line: string): boolean {
	return ["</end#$#$>", "<end#$#$>", "end#$#$"].includes(String(line ?? "").trim().toLowerCase());
}

function extractCustomGraphBody(text: unknown): string {
	const raw = stripFence(text);
	const lines = raw.split(/\r?\n/);
	const startIndex = lines.findIndex(isCustomGraphStartTag);

	if (startIndex === -1) {
		return raw;
	}

	const endIndex = lines.findIndex((line, index) => index > startIndex && isCustomGraphEndTag(line));
	const bodyLines = endIndex === -1
		? lines.slice(startIndex + 1)
		: lines.slice(startIndex + 1, endIndex);

	return bodyLines.join("\n").trim();
}

export function extractCustomGraph(text: unknown): ExtractedGraph {
	const raw = extractCustomGraphBody(text);
	const payload: ExtractedGraph = {
		nodes: [],
		relations: [],
		nodeDeletes: [],
		relationDeletes: [],
		schemaSuggestions: {
			nodeTypes: [],
			relationshipTypes: [],
		},
	};
	const skippedLines: number[] = [];

	for (const [index, line] of raw.split(/\r?\n/).entries()) {
		const trimmedLine = line.trim().replace(/^[-*]\s+/, "");
		const trimmed = String(trimmedLine);

		if (!trimmed || trimmed.startsWith("#") || trimmed === "GRAPH" || trimmed === "NODES" || trimmed === "RELATIONS") {
			continue;
		}

		const rawParts = splitPipelineFields(trimmed);
		const parts = rawParts.map((p) => decodePipelineField(p));
		const recordType = parts[0]?.toUpperCase();

		if (recordType === "NODE" || recordType === "NODE_CREATE" || recordType === "NODE_UPDATE") {
			const [, name, label, type = "", description = "", scope = "", metadata = ""] = parts;

			if (!name || !label) {
				skippedLines.push(index + 1);
				continue;
			}

			payload.nodes.push({
				name,
				label,
				type,
				description,
				scope,
				metadata,
				operation: recordType === "NODE" ? "upsert" : recordType.replace("NODE_", "").toLowerCase(),
			});
			continue;
		}

		if (recordType === "NODE_DELETE") {
			const [, name, metadata = ""] = parts;

			if (!name) {
				skippedLines.push(index + 1);
				continue;
			}

			payload.nodeDeletes.push({ name, metadata, operation: "delete" });
			continue;
		}

		if (recordType === "RELATION" || recordType === "EDGE" || recordType === "RELATION_CREATE" || recordType === "RELATION_UPDATE") {
			const [, sourceName, targetName, relation = "", information = "", description = "", scope = "", metadata = ""] = parts;

			if (!sourceName || !targetName) {
				skippedLines.push(index + 1);
				continue;
			}

			payload.relations.push({
				sourceName,
				targetName,
				relation,
				information,
				description,
				scope,
				metadata,
				operation: recordType === "RELATION" || recordType === "EDGE" ? "upsert" : recordType.replace("RELATION_", "").toLowerCase(),
			});
			continue;
		}

		if (recordType === "RELATION_DELETE") {
			const [, sourceName, targetName, relation = "", metadata = ""] = parts;

			if (!sourceName || !targetName || !relation) {
				skippedLines.push(index + 1);
				continue;
			}

			payload.relationDeletes.push({ sourceName, targetName, relation, metadata, operation: "delete" });
			continue;
		}

		if (recordType === "NODE_TYPE_SUGGESTION") {
			const [, name, description = "", reason = ""] = parts;

			if (!name || !description) {
				skippedLines.push(index + 1);
				continue;
			}

			payload.schemaSuggestions.nodeTypes.push({ name, description, reason });
			continue;
		}

		if (recordType === "RELATION_TYPE_SUGGESTION") {
			const [, name, description = "", reason = ""] = parts;

			if (!name || !description) {
				skippedLines.push(index + 1);
				continue;
			}

			payload.schemaSuggestions.relationshipTypes.push({ name, description, reason });
			continue;
		}

		skippedLines.push(index + 1);
	}

	if (
		payload.nodes.length === 0
		&& payload.relations.length === 0
		&& payload.nodeDeletes.length === 0
		&& payload.relationDeletes.length === 0
	) {
		payload.warnings = [
			...(payload.warnings ?? []),
			"LLM response did not contain graph mutation records.",
		];
	}

	if (skippedLines.length > 0) {
		payload.warnings = [
			...(payload.warnings ?? []),
			`Skipped malformed graph lines: ${skippedLines.join(", ")}`,
		];
	}

	return payload;
}

export function parseGraphExtraction(text: unknown): ExtractedGraph {
	return extractCustomGraph(text);
}

function graphRecordLine(recordType: string, fields: unknown[]): string {
	return [recordType, ...fields].map(encodePipelineField).join("|");
}

// Renders a normalized payload back into the pipe-delimited record block stored on HITL proposals.
// Accepts normalized records and records from reviewer edits (operation and metadata optional).
export function formatGraphRecords(graphPayload: {
	nodes?: (GraphNode & { operation?: string })[];
	relations?: (GraphRelation & { operation?: string })[];
	nodeDeletes?: { id?: string; name?: string; metadata?: string }[];
	relationDeletes?: RelationDelete[];
	schemaSuggestions?: { nodeTypes?: RawSuggestion[]; relationshipTypes?: RawSuggestion[] };
}): string {
	const lines: string[] = [];
	for (const node of graphPayload.nodes ?? []) {
		lines.push(graphRecordLine(node.operation === "update" ? "NODE_UPDATE" : "NODE_CREATE", [
			node.name || graphNameFromId(node.id),
			node.label || node.name || graphNameFromId(node.id),
			node.type || "",
			node.description || "",
			formatScope(node.scope),
			node.metadata || "",
		]));
	}
	for (const nodeDelete of graphPayload.nodeDeletes ?? []) {
		lines.push(graphRecordLine("NODE_DELETE", [
			nodeDelete.name || graphNameFromId(nodeDelete.id),
			nodeDelete.metadata || "",
		]));
	}
	for (const relation of graphPayload.relations ?? []) {
		lines.push(graphRecordLine(relation.operation === "update" ? "RELATION_UPDATE" : "RELATION_CREATE", [
			graphNameFromId(relation.sourceId),
			graphNameFromId(relation.targetId),
			relation.relation || "",
			relation.information || "",
			relation.description || "",
			formatScope(relation.scope),
			relation.metadata || "",
		]));
	}
	for (const relationDelete of graphPayload.relationDeletes ?? []) {
		lines.push(graphRecordLine("RELATION_DELETE", [
			graphNameFromId(relationDelete.sourceId),
			graphNameFromId(relationDelete.targetId),
			relationDelete.relation || "",
			relationDelete.metadata || "",
		]));
	}
	for (const suggestion of graphPayload.schemaSuggestions?.nodeTypes ?? []) {
		lines.push(graphRecordLine("NODE_TYPE_SUGGESTION", [
			suggestion.name,
			suggestion.description,
			suggestion.reason,
		]));
	}
	for (const suggestion of graphPayload.schemaSuggestions?.relationshipTypes ?? []) {
		lines.push(graphRecordLine("RELATION_TYPE_SUGGESTION", [
			suggestion.name,
			suggestion.description,
			suggestion.reason,
		]));
	}

	return [
		"<start#$#$>",
		...lines,
		"</end#$#$>",
	].join("\n");
}

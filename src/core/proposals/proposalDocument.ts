import type { Proposal } from "../contracts/records.ts";

// The text of a pending proposal as one document: what the vector store embeds for search by meaning, and what
// Ask shows the model as unverified knowledge. Header lines first, then the user's input and the proposed records.
export function proposalDocument(note: Proposal): string {
	return [
		"Pending HITL ingestion proposal",
		`Status: ${note.status || "pending"}`,
		`User: ${note.userName || "unknown"}`,
		`Source: ${note.source || "unknown"}`,
		`Scope: ${note.scope || "none"}`,
		`Created at: ${note.createdAt || ""}`,
		"",
		"Human input:",
		String(note.userInput ?? "").trim(),
		"",
		"LLM proposed graph mutations:",
		String(note.llmResponse ?? "").trim(),
	].join("\n").trim();
}

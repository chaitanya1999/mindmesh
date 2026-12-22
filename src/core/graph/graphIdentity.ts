import crypto from "node:crypto";
import { toSnakeCase } from "../../shared/text.ts";

// Canonical ids, shared by Neo4j and Chroma: "node:<name>" for nodes, "rel:<hash of source:relation:target>" for
// relations (core.md). Relation ids and node names are derived only here, so every path builds the same ids.

// A node's name from its id ("node:booking_screen" -> "booking_screen"); a bare name is returned as it is.
export function graphNameFromId(value: unknown): string {
	return String(value ?? "").replace(/^node:/i, "");
}

// A node name from a name, label or id, as records give it: snake_case, without the node: prefix.
export function normalizeNodeName(value: unknown): string {
	return toSnakeCase(graphNameFromId(String(value ?? "").trim()));
}

// A node id from an id ("node:booking_screen") or a bare name typed by a person or an agent ("Booking Screen").
export function nodeIdFromReference(text: string): string {
	return text.startsWith("node:") ? text : `node:${toSnakeCase(text)}`;
}

// The display label of a node that has none ("booking_screen" -> "Booking Screen").
export function labelFromName(name: string): string {
	return name
		.split("_")
		.filter(Boolean)
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join(" ");
}

function stableHash(value: string): string {
	return crypto.createHash("sha1").update(value).digest("hex").slice(0, 12);
}

// Recompute it when a relation's type or endpoints change (core.md).
export function relationIdFor(sourceId: string, relation: string, targetId: string): string {
	return `rel:${stableHash(`${sourceId}:${relation}:${targetId}`)}`;
}

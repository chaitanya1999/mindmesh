import { toSnakeCase } from "../../shared/text.ts";
import { httpError } from "../../shared/httpError.ts";
import type { GraphNode, GraphRelation } from "../contracts/records.ts";
import { parseScope, scopeEnabled } from "../contracts/scope.ts";
import type { ScopeInput } from "../contracts/scope.ts";
import { labelFromName, nodeIdFromReference, relationIdFor } from "../graph/graphIdentity.ts";
import type { formatGraphRecords } from "../ingestion/recordSyntax.ts";
import { nodeNamePrefix, withNamePrefix } from "../schema/graphSchema.ts";
import type { GraphSchemaFile } from "../schema/graphSchema.ts";

// Records typed by people: the node and relation forms of the main page and the reviewer's direct edits.
// Form fields become graph records with canonical ids; required fields missing are a 400.

// Manual and reviewer edits arrive as form fields.
export interface RecordFormFields {
	id?: string;
	name?: string;
	label?: string;
	type?: string;
	description?: string;
	scope?: ScopeInput;
	sourceId?: string;
	targetId?: string;
	relation?: string;
	information?: string;
}

// Records of hand-made proposals and reviewer edits; formatGraphRecords() turns them into proposal text.
export type FormRecords = Parameters<typeof formatGraphRecords>[0];

export function requireString(value: unknown, fieldName: string): string {
	const text = String(value ?? "").trim();
	if (!text) {
		throw httpError(`${fieldName} is required.`, 400);
	}

	return text;
}

export function requireUserName(value: unknown): string {
	const userName = String(value ?? "").trim();
	if (!userName) {
		throw httpError("User name is required.", 400);
	}

	return userName;
}

// `schema`: a new node's name left empty is derived from the label with its type's name prefix (apex_ + label).
export function normalizeManualNode(body: RecordFormFields | null | undefined, existingId = "", schema: GraphSchemaFile | null = null): GraphNode {
	// A node's id is node:<name>, so the name of an existing node is fixed; only the label is free text.
	const existingName = existingId.replace(/^node:/, "");
	if (existingName && body?.name && toSnakeCase(body.name) !== existingName) {
		throw httpError(`Node names are permanent identifiers (${existingId}); renaming is not supported. Change the label instead.`, 400);
	}
	const name = existingName || toSnakeCase(body?.name) || withNamePrefix(body?.label, nodeNamePrefix(schema, body?.type));
	if (!name) {
		throw httpError("Node name or label is required.", 400);
	}

	return {
		id: existingId || body?.id || `node:${name}`,
		label: String(body?.label || labelFromName(name)).trim(),
		name,
		type: requireString(toSnakeCase(body?.type), "Node type"),
		description: String(body?.description ?? "").trim(),
		// Switched-off scopes are not taken from forms (editNode keeps the stored value).
		scope: scopeEnabled("node") ? parseScope(body?.scope) : [],
	};
}

// Accepts a node id ("node:booking_screen") or a bare name typed into the relation form.
function manualNodeId(value: unknown, fieldName: string): string {
	return nodeIdFromReference(requireString(value, fieldName));
}

export function normalizeManualRelation(body: RecordFormFields | null | undefined, existingId = ""): GraphRelation {
	const sourceId = manualNodeId(body?.sourceId, "sourceId");
	const targetId = manualNodeId(body?.targetId, "targetId");
	const relation = requireString(toSnakeCase(body?.relation), "Relation type");

	return {
		id: existingId || body?.id || relationIdFor(sourceId, relation, targetId),
		sourceId,
		targetId,
		relation,
		information: String(body?.information ?? "").trim(),
		description: String(body?.description ?? "").trim(),
		scope: scopeEnabled("relation") ? parseScope(body?.scope) : [],
	};
}

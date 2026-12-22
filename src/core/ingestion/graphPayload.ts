import { toSnakeCase } from "../../shared/text.ts";
import type { GraphNode, GraphRelation, NodeDelete, RelationDelete, SchemaViolation, TypeSuggestion } from "../contracts/records.ts";
import { formatScope, mergeScope, parseScope, scopeDimensions, scopeEnabled, scopeProblems } from "../contracts/scope.ts";
import type { Scope, ScopeInput, ScopeKind } from "../contracts/scope.ts";
import { labelFromName, normalizeNodeName, relationIdFor } from "../graph/graphIdentity.ts";
import type { GraphSchemaFile } from "../schema/graphSchema.ts";

// Graph payloads: the record types, and normalizeGraphPayload() (canonical ids, merged duplicates, schema
// violations and type suggestions). The pipe text the model writes is read and written in recordSyntax.ts.

export type RecordOperation = "create" | "update" | "upsert" | "delete";

// Records as the model (or an agent, or the reviewer's edit) wrote them: every field optional, names not yet
// normalized. Endpoints may be given by name or by id.
export interface RawNodeRecord {
	id?: string;
	name?: string;
	label?: string;
	type?: string;
	description?: string;
	scope?: ScopeInput;
	metadata?: string;
	operation?: string;
}

export interface RawRelationRecord {
	id?: string;
	sourceName?: string;
	source?: string;
	sourceId?: string;
	targetName?: string;
	target?: string;
	targetId?: string;
	relation?: string;
	information?: string;
	description?: string;
	scope?: ScopeInput;
	metadata?: string;
	operation?: string;
}

export interface RawNodeDelete {
	id?: string;
	name?: string;
	metadata?: string;
	operation?: string;
}

export interface RawRelationDelete {
	id?: string;
	sourceName?: string;
	source?: string;
	sourceId?: string;
	targetName?: string;
	target?: string;
	targetId?: string;
	relation?: string;
	metadata?: string;
	operation?: string;
}

export interface RawSuggestion {
	name?: string;
	description?: string;
	reason?: string;
}

export interface RawGraphPayload {
	nodes?: RawNodeRecord[];
	relations?: RawRelationRecord[];
	nodeDeletes?: RawNodeDelete[];
	relationDeletes?: RawRelationDelete[];
	schemaSuggestions?: { nodeTypes?: RawSuggestion[]; relationshipTypes?: RawSuggestion[] };
	warnings?: string[];
}

// What extractCustomGraph() reads out of a response: every list present, warnings for skipped lines.
export interface ExtractedGraph extends RawGraphPayload {
	nodes: RawNodeRecord[];
	relations: RawRelationRecord[];
	nodeDeletes: RawNodeDelete[];
	relationDeletes: RawRelationDelete[];
	// The parser keeps only suggestions with a name and a description.
	schemaSuggestions: { nodeTypes: TypeSuggestion[]; relationshipTypes: TypeSuggestion[] };
}

// Normalized records (normalizeGraphPayload()): canonical ids, snake_case names and types, parsed scopes, and the
// review signals and operation that exist only in proposals.
export interface PayloadNode extends GraphNode {
	metadata: string;
	operation: RecordOperation;
	// Set when a node type's name prefix is missing; a violation only for a new node (resolveGraphPayload()).
	missingNamePrefix?: string;
}

export interface PayloadRelation extends GraphRelation {
	metadata: string;
	operation: RecordOperation;
}

export interface PayloadNodeDelete extends NodeDelete {
	name: string;
	metadata: string;
	operation: "delete";
}

export interface PayloadRelationDelete extends RelationDelete {
	sourceId: string;
	targetId: string;
	relation: string;
	metadata: string;
	operation: "delete";
}

export interface NormalizedSuggestions {
	nodeTypes: (TypeSuggestion & { description: string; reason: string })[];
	relationshipTypes: (TypeSuggestion & { description: string; reason: string })[];
}

export interface NormalizedPayload {
	nodes: PayloadNode[];
	relations: PayloadRelation[];
	nodeDeletes: PayloadNodeDelete[];
	relationDeletes: PayloadRelationDelete[];
	schemaSuggestions: NormalizedSuggestions;
	schemaViolations: SchemaViolation[];
	schemaWarnings: string[];
	scopeDropped: boolean;
}

function operationOf(value: string | undefined, fallback: RecordOperation): RecordOperation {
	return value === "create" || value === "update" || value === "upsert" || value === "delete" ? value : fallback;
}

function normalizeSuggestions(rawSuggestions: RawGraphPayload["schemaSuggestions"] = {}): NormalizedSuggestions {
	const nodeTypes = (rawSuggestions.nodeTypes ?? []).map((suggestion) => ({
		name: toSnakeCase(suggestion.name),
		description: suggestion.description || "",
		reason: suggestion.reason || "",
	})).filter((suggestion) => suggestion.name);

	const relationshipTypes = (rawSuggestions.relationshipTypes ?? []).map((suggestion) => ({
		name: toSnakeCase(suggestion.name),
		description: suggestion.description || "",
		reason: suggestion.reason || "",
	})).filter((suggestion) => suggestion.name);

	return { nodeTypes, relationshipTypes };
}

function addImplicitSuggestionsFromPayload(payload: RawGraphPayload, schema: GraphSchemaFile, schemaSuggestions: NormalizedSuggestions): void {
	const approvedNodeTypes = new Set((schema?.nodeTypes ?? []).map((entry) => toSnakeCase(entry.name)).filter(Boolean));
	const approvedRelationshipTypes = new Set((schema?.relationshipTypes ?? []).map((entry) => toSnakeCase(entry.name)).filter(Boolean));
	const suggestedNodeTypes = new Set(schemaSuggestions.nodeTypes.map((entry) => entry.name));
	const suggestedRelationshipTypes = new Set(schemaSuggestions.relationshipTypes.map((entry) => entry.name));

	for (const rawNode of payload.nodes ?? []) {
		const type = toSnakeCase(rawNode.type);

		if (!type || approvedNodeTypes.has(type) || suggestedNodeTypes.has(type)) {
			continue;
		}

		schemaSuggestions.nodeTypes.push({
			name: type,
			description: `Node type inferred from extracted NODE records.`,
			reason: `The LLM used "${type}" as a node type without an explicit NODE_TYPE_SUGGESTION record.`,
		});
		suggestedNodeTypes.add(type);
	}

	for (const rawRelation of payload.relations ?? []) {
		const relation = toSnakeCase(rawRelation.relation);

		if (!relation || approvedRelationshipTypes.has(relation) || suggestedRelationshipTypes.has(relation)) {
			continue;
		}

		schemaSuggestions.relationshipTypes.push({
			name: relation,
			description: `Relationship type inferred from extracted RELATION records.`,
			reason: `The LLM used "${relation}" as a relationship type without an explicit RELATION_TYPE_SUGGESTION record.`,
		});
		suggestedRelationshipTypes.add(relation);
	}
}

// There are no fallback types: a blank or unknown type is a schema violation, so it always reaches review.
function buildSchemaRules(schema: GraphSchemaFile | null) {
	const enforceSchema = Boolean(schema);
	const allowedNodeTypes = new Set((schema?.nodeTypes ?? []).map((entry) => toSnakeCase(entry.name)).filter(Boolean));
	const allowedRelationshipTypes = new Set((schema?.relationshipTypes ?? []).map((entry) => toSnakeCase(entry.name)).filter(Boolean));

	return {
		enforceSchema,
		allowedNodeTypes,
		allowedRelationshipTypes,
		// Node type -> required name prefix (schema nodeTypes[].namePrefix).
		namePrefixes: new Map((schema?.nodeTypes ?? []).filter((entry) => entry.namePrefix).map((entry) => [toSnakeCase(entry.name), String(entry.namePrefix)])),
		nodeScopeDimensions: scopeDimensions(schema, "node"),
		relationScopeDimensions: scopeDimensions(schema, "relation"),
	};
}

// The scope of a record, or [] with a warning when that kind of scope is switched off (config scope.*).
// `dropped` collects the records whose scope was ignored.
function recordScope(rawScope: ScopeInput, kind: ScopeKind, label: string, warnings: string[], dropped: string[]): Scope {
	const scope = parseScope(rawScope);
	if (scope.length > 0 && !scopeEnabled(kind)) {
		warnings.push(`Ignored scope "${formatScope(scope)}" on ${label}: ${kind} scopes are switched off.`);
		dropped.push(label);
		return [];
	}
	return scope;
}

function schemaViolation(kind: string, value: string, message: string, record: Record<string, unknown> = {}): SchemaViolation {
	return {
		kind,
		value,
		message,
		record,
	};
}

function preferText(existingValue: unknown, nextValue: unknown): string {
	const existingText = String(existingValue ?? "");
	const nextText = String(nextValue ?? "");

	if (!existingText) {
		return nextText;
	}

	if (!nextText || existingText === nextText) {
		return existingText;
	}

	return nextText.length > existingText.length ? nextText : existingText;
}

function mergeRelation(existingRelation: PayloadRelation | undefined, nextRelation: PayloadRelation): PayloadRelation {
	if (!existingRelation) {
		return nextRelation;
	}

	return {
		...existingRelation,
		information: preferText(existingRelation.information, nextRelation.information),
		description: preferText(existingRelation.description, nextRelation.description),
		scope: mergeScope(existingRelation.scope, nextRelation.scope),
		metadata: preferText(existingRelation.metadata, nextRelation.metadata),
	};
}

function mergeNode(existingNode: PayloadNode | undefined, nextNode: PayloadNode): PayloadNode {
	if (!existingNode) {
		return nextNode;
	}

	return {
		...existingNode,
		label: existingNode.label || nextNode.label,
		type: existingNode.type || nextNode.type,
		description: nextNode.description
			? nextNode.description
			: existingNode.description,
		scope: mergeScope(existingNode.scope, nextNode.scope),
		metadata: nextNode.metadata
			? nextNode.metadata
			: existingNode.metadata,
	};
}

export function normalizeGraphPayload(payload: RawGraphPayload, { schema = null }: { schema?: GraphSchemaFile | null } = {}): NormalizedPayload {
	const nodeMap = new Map<string, PayloadNode>();
	const warnings = [...(payload.warnings ?? [])];
	const droppedScopes: string[] = [];
	const schemaViolations: SchemaViolation[] = [];
	const schemaSuggestions = normalizeSuggestions(payload.schemaSuggestions);
	if (schema) {
		addImplicitSuggestionsFromPayload(payload, schema, schemaSuggestions);
	}
	const schemaRules = buildSchemaRules(schema);

	for (const rawNode of payload.nodes ?? []) {
		const name = normalizeNodeName(rawNode.name || rawNode.label);
		if (!name) {
			continue;
		}

		const nodeType = toSnakeCase(rawNode.type);
		if (schemaRules.enforceSchema && !schemaRules.allowedNodeTypes.has(nodeType)) {
			const message = nodeType
				? `Node "${name}" uses unknown node type "${nodeType}".`
				: `Node "${name}" has no node type.`;
			warnings.push(message);
			schemaViolations.push(schemaViolation("nodeType", nodeType, message, { name, label: rawNode.label || labelFromName(name) }));
		}

		const scope = recordScope(rawNode.scope, "node", `node "${name}"`, warnings, droppedScopes);
		const nodeScopeProblems = schemaRules.enforceSchema ? scopeProblems(scope, schemaRules.nodeScopeDimensions) : [];
		if (nodeScopeProblems.length > 0) {
			const message = `Node "${name}" has an invalid scope: ${nodeScopeProblems.join("; ")}.`;
			warnings.push(message);
			schemaViolations.push(schemaViolation("scope", formatScope(scope), message, { name, label: rawNode.label || labelFromName(name) }));
		}

		const normalizedNode: PayloadNode = {
			id: rawNode.id || `node:${name}`,
			label: rawNode.label || labelFromName(name),
			name,
			type: nodeType,
			description: rawNode.description || "",
			scope,
			metadata: rawNode.metadata || "",
			operation: operationOf(rawNode.operation, "upsert"),
		};
		// Only marked here: whether the missing prefix is a violation depends on the node being new, which
		// resolveGraphPayload() knows (an existing node keeps its name).
		const namePrefix = schemaRules.namePrefixes.get(nodeType);
		if (namePrefix && !name.startsWith(namePrefix)) {
			normalizedNode.missingNamePrefix = namePrefix;
		}
		nodeMap.set(name, mergeNode(nodeMap.get(name), normalizedNode));
	}

	const relationMap = new Map<string, PayloadRelation>();

	for (const rawRelation of payload.relations ?? []) {
		const sourceName = normalizeNodeName(rawRelation.sourceName || rawRelation.source || rawRelation.sourceId);
		const targetName = normalizeNodeName(rawRelation.targetName || rawRelation.target || rawRelation.targetId);
		const relation = toSnakeCase(rawRelation.relation);

		if (!sourceName || !targetName) {
			continue;
		}

		if (schemaRules.enforceSchema && !schemaRules.allowedRelationshipTypes.has(relation)) {
			const message = relation
				? `Relation "${sourceName}" -> "${targetName}" uses unknown relationship type "${relation}".`
				: `Relation "${sourceName}" -> "${targetName}" has no relationship type.`;
			warnings.push(message);
			schemaViolations.push(schemaViolation("relationshipType", relation, message, { sourceName, targetName, relation }));
		}

		const scope = recordScope(rawRelation.scope, "relation", `relation "${sourceName}" -> "${targetName}"`, warnings, droppedScopes);
		const relationScopeProblems = schemaRules.enforceSchema ? scopeProblems(scope, schemaRules.relationScopeDimensions) : [];
		if (relationScopeProblems.length > 0) {
			const message = `Relation "${sourceName}" -> "${targetName}" has an invalid scope: ${relationScopeProblems.join("; ")}.`;
			warnings.push(message);
			schemaViolations.push(schemaViolation("scope", formatScope(scope), message, { sourceName, targetName, relation }));
		}

		// Relations never create nodes. An endpoint without a node record here is a reference to an
		// existing node; resolveGraphPayload() in graphResolution.js checks that it exists.
		const sourceId = nodeMap.get(sourceName)?.id ?? `node:${sourceName}`;
		const targetId = nodeMap.get(targetName)?.id ?? `node:${targetName}`;
		const relationId = rawRelation.id || relationIdFor(sourceId, relation, targetId);

		const normalizedRelation: PayloadRelation = {
			id: relationId,
			sourceId,
			targetId,
			relation,
			information: rawRelation.information ?? "",
			description: rawRelation.description ?? "",
			scope,
			metadata: rawRelation.metadata ?? "",
			operation: operationOf(rawRelation.operation, "upsert"),
		};
		relationMap.set(relationId, mergeRelation(relationMap.get(relationId), normalizedRelation));
	}

	const nodeDeleteMap = new Map<string, PayloadNodeDelete>();
	for (const rawNodeDelete of payload.nodeDeletes ?? []) {
		const name = normalizeNodeName(rawNodeDelete.name || rawNodeDelete.id);
		if (!name) {
			continue;
		}

		const id = rawNodeDelete.id || `node:${name}`;
		const existingNodeDelete = nodeDeleteMap.get(id);
		nodeDeleteMap.set(id, {
			id,
			name,
			metadata: preferText(existingNodeDelete?.metadata, rawNodeDelete.metadata),
			operation: "delete",
		});
	}

	const relationDeleteMap = new Map<string, PayloadRelationDelete>();
	for (const rawRelationDelete of payload.relationDeletes ?? []) {
		const sourceName = normalizeNodeName(rawRelationDelete.sourceName || rawRelationDelete.source || rawRelationDelete.sourceId);
		const targetName = normalizeNodeName(rawRelationDelete.targetName || rawRelationDelete.target || rawRelationDelete.targetId);
		const relation = toSnakeCase(rawRelationDelete.relation);

		if (!sourceName || !targetName || !relation) {
			continue;
		}

		const sourceId = `node:${sourceName}`;
		const targetId = `node:${targetName}`;
		const id = rawRelationDelete.id || relationIdFor(sourceId, relation, targetId);
		const existingRelationDelete = relationDeleteMap.get(id);
		relationDeleteMap.set(id, {
			id,
			sourceId,
			targetId,
			relation,
			metadata: preferText(existingRelationDelete?.metadata, rawRelationDelete.metadata),
			operation: "delete",
		});
	}

	return {
		nodes: [...nodeMap.values()],
		relations: [...relationMap.values()],
		nodeDeletes: [...nodeDeleteMap.values()],
		relationDeletes: [...relationDeleteMap.values()],
		schemaSuggestions,
		schemaViolations,
		schemaWarnings: [...new Set(warnings)],
		// True when a switched-off scope was dropped, so stored proposal text is rewritten without it.
		scopeDropped: droppedScopes.length > 0,
	};
}

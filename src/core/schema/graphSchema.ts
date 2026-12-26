import crypto from "node:crypto";
import fs from "node:fs";

import { writeFileAtomic } from "../../shared/files.ts";
import { toSnakeCase } from "../../shared/text.ts";
import type { SchemaSuggestions } from "../contracts/records.ts";
import { rememberScopeDimensions, scopeEnabled } from "../contracts/scope.ts";
import type { ScopeKind } from "../contracts/scope.ts";

// An approved node or relationship type. `namePrefix` only on node types; `reason` is optional prose.
export interface SchemaTypeEntry {
	name: string;
	description?: string;
	namePrefix?: string;
	reason?: string;
	[key: string]: unknown;
}

export interface PropertyConstraints {
	pattern?: string;
	immutable?: boolean;
	maxLength?: number | null;
	allowedValues?: unknown[];
}

// A field descriptor (nodeProperties / relationshipProperties). The `scope` field also lists its dimensions and
// the domain guidance lines.
export interface PropertyField {
	name: string;
	description?: string;
	constraints?: PropertyConstraints;
	dimensions?: { name?: string; label?: string; description?: string; allowedValues?: unknown[] }[];
	guidance?: unknown[];
	[key: string]: unknown;
}

// The schema file as written (README "Graph Schema").
export interface GraphSchemaFile {
	nodeTypes?: SchemaTypeEntry[];
	relationshipTypes?: SchemaTypeEntry[];
	nodeProperties?: { required?: string[]; optional?: string[]; fields?: PropertyField[] };
	relationshipProperties?: { required?: string[]; optional?: string[]; fields?: PropertyField[] };
	projectGuidance?: string | string[];
	[key: string]: unknown;
}

// The schema as loaded: type lists normalized, and the file path it came from.
export interface GraphSchema extends GraphSchemaFile {
	path: string;
	nodeTypes: SchemaTypeEntry[];
	relationshipTypes: SchemaTypeEntry[];
}

// What the schema functions read the file path from: the config (`schema.path`) or a loaded schema (`path`).
export type SchemaSource = { schema?: { path?: string }; path?: string } | null | undefined;

// What the schema editor loads and saves.
export interface EditableSchema {
	path: string;
	pathLabel: string;
	schema: GraphSchemaFile;
	rawJson: string;
	formattedJson: string;
	contentHash: string;
}

function readJson(filePath: string): GraphSchemaFile {
	if (!filePath || !fs.existsSync(filePath)) {
		throw new Error(`Graph schema file not found: ${filePath}`);
	}

	return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function schemaPathFromConfig(config: SchemaSource): string {
	return config?.schema?.path || config?.path || "";
}

// Short hash of the schema file's text. The editor sends it back on save, so a file changed in the meantime (for
// example by an approval that merged a type) is refused instead of overwritten.
export function schemaContentHash(text: string): string {
	return crypto.createHash("sha256").update(String(text)).digest("hex").slice(0, 16);
}

function readRawJson(filePath: string): string {
	if (!filePath || !fs.existsSync(filePath)) {
		throw new Error(`Graph schema file not found: ${filePath}`);
	}

	return fs.readFileSync(filePath, "utf8");
}

// A node type's name prefix: lowercase letters and digits ending with "_" (apex_). Every new node of that type must
// have a name starting with it (checked in resolveGraphPayload()), so artefacts of different types that share an
// API name get different ids.
const NAME_PREFIX_PATTERN = /^[a-z][a-z0-9]*_$/;

function cleanNamePrefix(value: unknown): string {
	return String(value ?? "").trim().toLowerCase();
}

function normalizeEntry(entry: SchemaTypeEntry): SchemaTypeEntry {
	const namePrefix = cleanNamePrefix(entry.namePrefix);
	const normalized: SchemaTypeEntry = {
		...entry,
		name: toSnakeCase(entry.name),
		description: String(entry.description ?? "").trim(),
		reason: String(entry.reason ?? "").trim(),
	};
	delete normalized.namePrefix;
	// An invalid prefix in a hand-edited file is ignored here; saving through the editor refuses it.
	return NAME_PREFIX_PATTERN.test(namePrefix) ? { ...normalized, namePrefix } : normalized;
}

// The name prefix of a node type ("" when it has none).
export function nodeNamePrefix(schema: GraphSchemaFile | null | undefined, type: unknown): string {
	const name = toSnakeCase(type);
	return (schema?.nodeTypes ?? []).find((entry) => entry.name === name)?.namePrefix ?? "";
}

// The name a form derives from a label: the type's prefix plus the snake_case label, unless it already has it.
export function withNamePrefix(name: unknown, prefix: string): string {
	const text = toSnakeCase(name);
	return !prefix || !text || text.startsWith(prefix) ? text : `${prefix}${text}`;
}

function assertPlainObject(value: unknown, label: string): asserts value is Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		throw new Error(`${label} must be an object.`);
	}
}

function normalizeTypeEntries(entries: unknown, { namePrefixes = false }: { namePrefixes?: boolean } = {}): SchemaTypeEntry[] {
	if (entries === undefined) {
		return [];
	}
	if (!Array.isArray(entries)) {
		throw new Error("Schema type lists must be arrays.");
	}

	const merged = new Map<string, SchemaTypeEntry>();
	for (const entry of entries as unknown[]) {
		assertPlainObject(entry, "Schema type entry");
		const name = toSnakeCase(entry.name);
		if (!name) {
			continue;
		}

		const existing = merged.get(name);
		const namePrefix = namePrefixes ? cleanNamePrefix(entry.namePrefix ?? existing?.namePrefix) : "";
		if (namePrefix && !NAME_PREFIX_PATTERN.test(namePrefix)) {
			throw new Error(`Name prefix "${namePrefix}" of node type ${name} must be lowercase letters and digits ending with "_" (for example apex_).`);
		}
		merged.set(name, {
			name,
			description: String(entry.description ?? existing?.description ?? "").trim(),
			...(namePrefix ? { namePrefix } : {}),
		});
	}

	return [...merged.values()].sort((left, right) => left.name.localeCompare(right.name));
}

export function normalizeEditableGraphSchema(schema: unknown): GraphSchemaFile {
	assertPlainObject(schema, "Graph schema");

	const normalized: GraphSchemaFile = {
		...schema,
		nodeTypes: normalizeTypeEntries(schema.nodeTypes, { namePrefixes: true }),
		relationshipTypes: normalizeTypeEntries(schema.relationshipTypes),
	};

	delete normalized.path;
	delete normalized.suggestions;
	return normalized;
}

export function readEditableGraphSchema(config: SchemaSource): EditableSchema {
	const filePath = schemaPathFromConfig(config);
	const rawJson = readRawJson(filePath);
	const schema = normalizeEditableGraphSchema(JSON.parse(rawJson));

	return {
		path: filePath,
		pathLabel: filePath,
		schema,
		rawJson,
		formattedJson: `${JSON.stringify(schema, null, "\t")}\n`,
		contentHash: schemaContentHash(rawJson),
	};
}

// `expectedHash`: the contentHash the editor loaded. When given and the file has changed since, nothing is written and
// a 409 is thrown. Admin restore passes none and overwrites on purpose.
export function saveEditableGraphSchema(config: SchemaSource, { rawJson, schema, expectedHash }: { rawJson?: string; schema?: unknown; expectedHash?: string } = {}): EditableSchema {
	const filePath = schemaPathFromConfig(config);
	if (expectedHash && schemaContentHash(readRawJson(filePath)) !== expectedHash) {
		throw Object.assign(
			new Error("The schema file changed since you opened it (for example an approval added a type). Click Reset to load the current schema, then make your change again."),
			{ status: 409, code: "SCHEMA_CHANGED" },
		);
	}
	const candidate = rawJson !== undefined
		? JSON.parse(String(rawJson))
		: schema;
	const normalized = normalizeEditableGraphSchema(candidate);
	const formattedJson = `${JSON.stringify(normalized, null, "\t")}\n`;

	writeFileAtomic(filePath, formattedJson);

	return {
		path: filePath,
		pathLabel: filePath,
		schema: normalized,
		rawJson: formattedJson,
		formattedJson,
		contentHash: schemaContentHash(formattedJson),
	};
}

export function loadGraphSchema(config: SchemaSource): GraphSchema {
	const raw = readJson(schemaPathFromConfig(config));
	rememberScopeDimensions(raw);

	return {
		...raw,
		path: schemaPathFromConfig(config),
		nodeTypes: (raw.nodeTypes ?? []).map(normalizeEntry).filter((entry) => entry.name),
		relationshipTypes: (raw.relationshipTypes ?? []).map(normalizeEntry).filter((entry) => entry.name),
	};
}

function formatTypeList(title: string, entries: SchemaTypeEntry[]): string {
	const lines = entries.length > 0
		? entries.map((entry) => `- ${entry.name}: ${entry.description || "No description."}${entry.namePrefix ? ` Name prefix: ${entry.namePrefix}` : ""}${entry.reason ? ` Reason: ${entry.reason}` : ""}`)
		: ["- None."];
	return [title, ...lines].join("\n");
}

function formatConstraintText(constraints: PropertyConstraints = {}): string {
	const parts: string[] = [];
	if (constraints.pattern) {
		parts.push(`pattern: ${constraints.pattern}`);
	}
	if (constraints.immutable) {
		parts.push("immutable");
	}
	if (constraints.maxLength !== undefined && constraints.maxLength !== null) {
		parts.push(`max length: ${constraints.maxLength}`);
	}
	if (constraints.allowedValues && Array.isArray(constraints.allowedValues) && constraints.allowedValues.length > 0) {
		parts.push(`allowed values: ${constraints.allowedValues.join(", ")}`);
	}
	return parts.length > 0 ? ` (${parts.join(", ")})` : "";
}

function formatPropertyGuidance(title: string, propertyFields: PropertyField[] = []): string {
	if (!propertyFields || propertyFields.length === 0) {
		return [title, "- No property descriptors defined."].join("\n");
	}

	const lines = propertyFields.map((field) => {
		const description = field.description || "No description.";
		const constraints = formatConstraintText(field.constraints);
		// Scope dimensions: one line each, with the values it allows.
		const dimensions = Array.isArray(field.dimensions) ? field.dimensions : [];
		return [
			`- ${field.name}: ${description}${constraints}`,
			...dimensions.map((dimension) => `  - ${dimension.name}: ${dimension.description || "No description."}${formatConstraintText({ allowedValues: dimension.allowedValues })}`),
		].join("\n");
	});

	return [title, ...lines].join("\n");
}

// The node and relation types that occur in one slice of the graph, with their descriptions, for prompts that need
// only those ({{NEIGHBORHOOD_TYPES}} in the nugget job). A type that is not in the schema is marked as such.
export function formatTypesInUse(schema: GraphSchema, { nodeTypes = [], relationTypes = [] }: { nodeTypes?: string[]; relationTypes?: string[] }): string {
	const describe = (entries: SchemaTypeEntry[], names: string[]): string[] => {
		const lines = [...new Set(names.filter(Boolean))].sort().map((name) => {
			const entry = entries.find((item) => item.name === name);
			return `- ${name}: ${entry ? entry.description || "No description." : "Not an approved type."}`;
		});
		return lines.length > 0 ? lines : ["- None."];
	};
	return [
		"Node types:",
		...describe(schema.nodeTypes, nodeTypes),
		"",
		"Relationship types:",
		...describe(schema.relationshipTypes, relationTypes),
	].join("\n");
}

export function formatSchemaCatalog(schema: GraphSchema): string {
	return [
		formatTypeList("Approved node types:", schema.nodeTypes),
		"",
		formatTypeList("Approved relationship types:", schema.relationshipTypes),
	].join("\n");
}

/**
 * Format property field guidance for injection into {{FIELD_GUIDANCE}} placeholder.
 * This renders per-property descriptions and constraints for both node and relationship fields.
 * Used by promptRegistry.js to inject field-level guidance after the OUTPUT SYNTAX section.
 */
// A switched-off scope (config scope.nodes / scope.relations) is left out of the guidance.
function guidanceFields(fields: PropertyField[] = [], kind: ScopeKind): PropertyField[] {
	return fields.filter((field) => field?.name !== "scope" || scopeEnabled(kind));
}

// Domain scope rules for {{SCOPE_GUIDANCE}}: the `guidance` lines of the `scope` field descriptors (naming
// conventions, how each dimension is used), one bullet each, for the kinds of scope switched on. The prompt file
// keeps only the generic scope rules. Empty when there are none.
export function formatScopeGuidance(schema: GraphSchemaFile | null | undefined): string {
	const kinds: [ScopeKind, PropertyField[] | undefined][] = [["node", schema?.nodeProperties?.fields], ["relation", schema?.relationshipProperties?.fields]];
	return kinds
		.filter(([kind]) => scopeEnabled(kind))
		.flatMap(([, fields]) => (fields ?? []).find((field) => field?.name === "scope")?.guidance ?? [])
		.map((line) => String(line ?? "").trim())
		.filter(Boolean)
		.map((line) => `- ${line}`)
		.join("\n");
}

// Project prose for {{PROJECT_GUIDANCE}}: the schema's top-level `projectGuidance` lines (what the project is, which
// knowledge matters), one bullet each, so the prompt files stay generic. A single string counts as one line.
export function formatProjectGuidance(schema: GraphSchemaFile | null | undefined): string {
	const lines = [schema?.projectGuidance ?? []].flat()
		.map((line) => String(line ?? "").trim())
		.filter(Boolean);
	return lines.length > 0
		? lines.map((line) => `- ${line}`).join("\n")
		: "- No project description is given.";
}

export function formatFieldGuidance(schema: GraphSchemaFile): string {
	const parts: string[] = [];
	const nodeFields = guidanceFields(schema.nodeProperties?.fields, "node");
	const relationFields = guidanceFields(schema.relationshipProperties?.fields, "relation");

	if (nodeFields.length > 0) {
		parts.push(formatPropertyGuidance("Node fields:", nodeFields));
	}

	if (relationFields.length > 0) {
		parts.push(formatPropertyGuidance("Relationship fields:", relationFields));
	}

	if (parts.length === 0) {
		return "No field descriptions defined in schema.";
	}

	return parts.join("\n\n");
}

/**
 * Merge proposal type suggestions into the approved schema file types.
 * Called when a HITL proposal is approved. Reads the raw schema file,
 * adds any new types from the proposal to the approved lists, and writes back.
 * Never writes to a `suggestions` section — suggestions live only in HITL records.
 */
export function mergeSchemaTypes(schema: { path: string }, schemaSuggestions: Partial<SchemaSuggestions> = {}): { nodeTypesAdded: number; relationshipTypesAdded: number } {
	const incomingNodeTypes = schemaSuggestions.nodeTypes ?? [];
	const incomingRelationshipTypes = schemaSuggestions.relationshipTypes ?? [];

	if (incomingNodeTypes.length === 0 && incomingRelationshipTypes.length === 0) {
		return { nodeTypesAdded: 0, relationshipTypesAdded: 0 };
	}

	const rawSchema = readJson(schema.path);
	const existingNodeNames = new Set((rawSchema.nodeTypes ?? []).map((e) => toSnakeCase(e.name)));
	const existingRelationNames = new Set((rawSchema.relationshipTypes ?? []).map((e) => toSnakeCase(e.name)));
	let nodeTypesAdded = 0;
	let relationshipTypesAdded = 0;

	const nextNodeTypes = [...(rawSchema.nodeTypes ?? [])];
	for (const suggestion of incomingNodeTypes) {
		const name = toSnakeCase(suggestion.name);
		if (name && !existingNodeNames.has(name)) {
			nextNodeTypes.push({ name, description: String(suggestion.description ?? "").trim() });
			existingNodeNames.add(name);
			nodeTypesAdded += 1;
		}
	}

	const nextRelationshipTypes = [...(rawSchema.relationshipTypes ?? [])];
	for (const suggestion of incomingRelationshipTypes) {
		const name = toSnakeCase(suggestion.name);
		if (name && !existingRelationNames.has(name)) {
			nextRelationshipTypes.push({ name, description: String(suggestion.description ?? "").trim() });
			existingRelationNames.add(name);
			relationshipTypesAdded += 1;
		}
	}

	if (nodeTypesAdded === 0 && relationshipTypesAdded === 0) {
		return { nodeTypesAdded: 0, relationshipTypesAdded: 0 };
	}

	const nextSchema = {
		...rawSchema,
		nodeTypes: nextNodeTypes,
		relationshipTypes: nextRelationshipTypes,
	};

	writeFileAtomic(schema.path, `${JSON.stringify(nextSchema, null, "\t")}\n`);

	return { nodeTypesAdded, relationshipTypesAdded };
}

export function buildApprovalSchema(baseSchema: GraphSchema, schemaSuggestions: Partial<SchemaSuggestions> = {}): GraphSchema {
    const approvalNodeTypes = new Map(baseSchema.nodeTypes.map(e => [e.name, e]));
    const approvalRelationTypes = new Map(baseSchema.relationshipTypes.map(e => [e.name, e]));
    
    for (const suggestion of (schemaSuggestions.nodeTypes ?? [])) {
        const name = toSnakeCase(suggestion.name);
        if (name && !approvalNodeTypes.has(name)) {
            approvalNodeTypes.set(name, { name, description: suggestion.description || "" });
        }
    }
    
    for (const suggestion of (schemaSuggestions.relationshipTypes ?? [])) {
        const name = toSnakeCase(suggestion.name);
        if (name && !approvalRelationTypes.has(name)) {
            approvalRelationTypes.set(name, { name, description: suggestion.description || "" });
        }
    }
    
    return {
        ...baseSchema,
        nodeTypes: [...approvalNodeTypes.values()],
        relationshipTypes: [...approvalRelationTypes.values()],
    };
}

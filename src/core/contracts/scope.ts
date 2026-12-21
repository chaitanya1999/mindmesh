// Scope: which parts of the organisation a node or relation belongs to, in named dimensions declared by the
// schema (for example `bu`: roofing, electrical, plumbing, appliance, pest, and `module`: warranty, billing, dispatch, payments). A scope is a
// sorted list of "dimension:value" entries (["bu:electrical", "bu:roofing", "module:warranty"]); its record form is
// "bu:electrical,roofing;module:warranty". A dimension without entries is not stated: it matches every filter on that dimension.
// Dimensions are independent; the engine knows no rules between them.
//
// Part of the contracts: every store filters by scope with these rules (matchesScope(), scopeFilterEntries()).

export type ScopeKind = "node" | "relation";

// A scope as stored and returned: sorted "dimension:value" entries.
export type Scope = string[];

// What callers may pass where a scope is read: record text, a list of entries, or { dimension: value(s) }.
export type ScopeInput = string | readonly string[] | Record<string, unknown> | null | undefined;

export interface ScopeSettings {
	nodes: boolean;
	relations: boolean;
}

export interface ScopeDimension {
	name: string;
	label: string;
	description: string;
	// null: any value is accepted.
	allowedValues: string[] | null;
}

// The part of the graph schema the scope rules read: the `dimensions` of the `scope` field descriptor.
export interface ScopeSchema {
	nodeProperties?: { fields?: ScopeFieldDescriptor[] };
	relationshipProperties?: { fields?: ScopeFieldDescriptor[] };
}

interface ScopeFieldDescriptor {
	name?: string;
	dimensions?: Array<{ name?: string; label?: string; description?: string; allowedValues?: unknown[] }>;
}

// Which kinds of scope are in use (config `scope.nodes`, `scope.relations`; set once by createMindMesh()).
// A switched-off kind keeps its record column, but values are dropped, prompts and forms leave it out, and
// filters ignore it. Stored values are kept.
// Both off unless config switches them on.
const DEFAULT_SCOPE_SETTINGS: ScopeSettings = { nodes: false, relations: false };
let scopeSettings: ScopeSettings = { ...DEFAULT_SCOPE_SETTINGS };

// Names of the dimensions declared by the last schema loaded (loadGraphSchema()). The vector store writes a
// "not stated" flag for each, because a Chroma filter cannot match a missing metadata key.
let knownDimensions: string[] = [];

export function setScopeSettings(settings: Partial<ScopeSettings> = {}): ScopeSettings {
	scopeSettings = {
		nodes: settings.nodes ?? DEFAULT_SCOPE_SETTINGS.nodes,
		relations: settings.relations ?? DEFAULT_SCOPE_SETTINGS.relations,
	};
	return getScopeSettings();
}

export function getScopeSettings(): ScopeSettings {
	return { ...scopeSettings };
}

export function scopeEnabled(kind: ScopeKind = "node"): boolean {
	return kind === "relation" ? scopeSettings.relations : scopeSettings.nodes;
}

function scopeName(value: unknown): string {
	return String(value ?? "")
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "_")
		.replace(/^_+|_+$/g, "");
}

// The dimension of an entry ("bu" for "bu:roofing"); "" for a value written without one.
export function scopeDimension(entry: string): string {
	const index = String(entry).indexOf(":");
	return index < 0 ? "" : String(entry).slice(0, index);
}

function scopeEntryValue(entry: string): string {
	const index = String(entry).indexOf(":");
	return index < 0 ? String(entry) : String(entry).slice(index + 1);
}

// Entries of one text: groups separated by ";", values by "," or spaces; a value takes the dimension written
// before it in its group ("bu:roofing,electrical"). A value with no dimension stays bare, and scopeProblems() reports it.
function parseScopeText(text: unknown): string[] {
	const entries: string[] = [];
	for (const group of String(text ?? "").split(";")) {
		let dimension = "";
		for (const token of group.split(/[,\s]+/)) {
			if (token.includes(":")) {
				dimension = scopeName(scopeDimension(token));
			}
			const value = scopeName(scopeEntryValue(token));
			if (value) {
				entries.push(dimension ? `${dimension}:${value}` : value);
			}
		}
	}
	return entries;
}

// "bu:roofing,Electrical; module:warranty", ["bu:roofing", "bu:electrical"], or { bu: "roofing", module: ["warranty"] } -> ["bu:electrical", "bu:roofing", "module:warranty"].
export function parseScope(value: ScopeInput): Scope {
	let entries: string[];
	if (Array.isArray(value)) {
		entries = value.flatMap(parseScopeText);
	} else if (value && typeof value === "object") {
		entries = Object.entries(value).flatMap(([dimension, values]) => (
			(Array.isArray(values) ? values : [values]).flatMap((item: unknown) => parseScopeText(`${dimension}:${String(item ?? "").replace(/;/g, ",")}`))
		));
	} else {
		entries = parseScopeText(value);
	}
	return [...new Set(entries)].sort();
}

// Entries grouped by dimension, in sorted order: Map { "bu" => ["electrical", "roofing"], "module" => ["warranty"] }.
export function scopeByDimension(scope: ScopeInput): Map<string, string[]> {
	const groups = new Map<string, string[]>();
	for (const entry of parseScope(scope)) {
		const dimension = scopeDimension(entry);
		groups.set(dimension, [...(groups.get(dimension) ?? []), scopeEntryValue(entry)]);
	}
	return groups;
}

// The pipe-record form: "bu:electrical,roofing;module:warranty".
export function formatScope(scope: ScopeInput): string {
	return [...scopeByDimension(scope)]
		.map(([dimension, values]) => (dimension ? `${dimension}:${values.join(",")}` : values.join(",")))
		.join(";");
}

// The scope dimensions declared for nodes ("node") or relations ("relation", falling back to the node
// dimensions): [{ name, label, description, allowedValues }], or null when the schema declares none (then any
// dimension and value is accepted). From the `dimensions` of the `scope` field descriptor.
export function scopeDimensions(schema: ScopeSchema | null | undefined, kind: ScopeKind = "node"): ScopeDimension[] | null {
	const fields = kind === "relation" ? schema?.relationshipProperties?.fields : schema?.nodeProperties?.fields;
	const declared = (fields ?? []).find((field) => field?.name === "scope")?.dimensions;
	if (!Array.isArray(declared) || declared.length === 0) {
		return kind === "relation" ? scopeDimensions(schema, "node") : null;
	}
	return declared
		.map((dimension) => ({
			name: scopeName(dimension?.name),
			label: String(dimension?.label || dimension?.name || ""),
			description: String(dimension?.description ?? ""),
			allowedValues: Array.isArray(dimension?.allowedValues) ? dimension.allowedValues.map(scopeName).filter(Boolean) : null,
		}))
		.filter((dimension) => dimension.name);
}

// Called by loadGraphSchema() so the vector store knows every declared dimension.
export function rememberScopeDimensions(schema: ScopeSchema | null | undefined): void {
	const names = new Set([...(scopeDimensions(schema, "node") ?? []), ...(scopeDimensions(schema, "relation") ?? [])].map((dimension) => dimension.name));
	knownDimensions = [...names].sort();
}

export function knownScopeDimensions(): string[] {
	return [...knownDimensions];
}

// Messages for values without a dimension, unknown dimensions, and values a dimension does not allow.
export function scopeProblems(scope: ScopeInput, dimensions: ScopeDimension[] | null | undefined): string[] {
	const problems: string[] = [];
	for (const [dimension, values] of scopeByDimension(scope)) {
		if (!dimension) {
			const example = dimensions?.[0]?.name ?? "dimension";
			problems.push(`scope value${values.length > 1 ? "s" : ""} ${values.map((value) => `"${value}"`).join(", ")} without a dimension (write ${example}:${values[0]})`);
			continue;
		}
		if (!dimensions) {
			continue;
		}
		const declared = dimensions.find((item) => item.name === dimension);
		if (!declared) {
			problems.push(`unknown scope dimension "${dimension}" (declared: ${dimensions.map((item) => item.name).join(", ")})`);
			continue;
		}
		const allowed = declared.allowedValues;
		const unknown = allowed ? values.filter((value) => !allowed.includes(value)) : [];
		if (allowed && unknown.length > 0) {
			problems.push(`unknown ${dimension} value${unknown.length > 1 ? "s" : ""} ${unknown.map((value) => `"${value}"`).join(", ")} (allowed: ${allowed.join(", ")})`);
		}
	}
	return problems;
}

// `next` applied over `existing`: each dimension `next` states replaces that dimension; the others are kept.
export function mergeScope(existing: ScopeInput, next: ScopeInput): Scope {
	const replaced = new Set(scopeByDimension(next).keys());
	return parseScope([...parseScope(existing).filter((entry) => !replaced.has(scopeDimension(entry))), ...parseScope(next)]);
}

// The filter entries for one kind, or [] when the filter is blank or that kind of scope is switched off.
export function scopeFilterEntries(filter: ScopeInput, kind: ScopeKind = "node"): Scope {
	return scopeEnabled(kind) ? parseScope(filter) : [];
}

// An item matches a filter when, for each filtered dimension, it states no value for that dimension or one
// of the filtered values.
export function matchesScope(itemScope: ScopeInput, filter: ScopeInput, kind: ScopeKind = "node"): boolean {
	const item = scopeByDimension(itemScope);
	return [...scopeByDimension(scopeFilterEntries(filter, kind))].every(([dimension, values]) => {
		const stated = item.get(dimension) ?? [];
		return stated.length === 0 || stated.some((value) => values.includes(value));
	});
}

// A filter or ingest scope from a request (text "bu:roofing;module:warranty", a list, or { bu: "roofing", module: "" }) in
// its record form, at most one value per dimension; "" for none (always "" when every kind of scope is off).
// Problems are a 400 error.
export function normalizeScopeFilter(value: ScopeInput, schema: ScopeSchema | null | undefined): string {
	const entries = parseScope(value);
	if (entries.length === 0 || (!scopeEnabled("node") && !scopeEnabled("relation"))) {
		return "";
	}
	const dimensions = scopeDimensions(schema, "node");
	const problems = scopeProblems(entries, dimensions);
	for (const [dimension, values] of scopeByDimension(entries)) {
		if (dimension && values.length > 1) {
			problems.push(`one ${dimension} value at most`);
		}
	}
	if (problems.length > 0) {
		const choices = dimensions ? ` Dimensions: ${dimensions.map((dimension) => `${dimension.name} (${(dimension.allowedValues ?? ["any value"]).join(", ")})`).join("; ")}.` : "";
		throw Object.assign(new Error(`Invalid scope: ${problems.join("; ")}.${choices} Leave it empty for no scope.`), { status: 400 });
	}
	return formatScope(entries);
}

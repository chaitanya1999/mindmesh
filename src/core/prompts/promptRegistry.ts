import fs from "node:fs";
import type { MindMeshConfig } from "../contracts/config.ts";
import { formatFieldGuidance, formatProjectGuidance, formatSchemaCatalog, formatScopeGuidance, formatTypesInUse, loadGraphSchema } from "../schema/graphSchema.ts";
import type { GraphSchema } from "../schema/graphSchema.ts";
import { scopeEnabled } from "../contracts/scope.ts";
import type { ScopeKind } from "../contracts/scope.ts";

// The prompts loaded at startup (loadPrompts()). The *Template entries are the raw files; extraction and Ask
// render them per request so schema edits apply at once. The job prompts are raw templates too, rendered per job
// (buildJobSystemPrompt()).
export interface Prompts {
	extractionSystem: string;
	extractionSystemTemplate: string;
	answerSystem: string;
	answerSystemTemplate: string;
	contextFormat: string;
	jobScannerSystem: string;
	jobNuggetSystem: string;
	graphSchema: GraphSchema;
}

// A HITL regeneration: the reviewer's notes and the proposal they want revised.
export interface ReviewerRevision {
	reviewerNotes?: string;
	previousProposal?: string;
}

const GRAPH_SCHEMA_PLACEHOLDER = "{{GRAPH_SCHEMA}}";
const EXISTING_GRAPH_CONTEXT_PLACEHOLDER = "{{EXISTING_GRAPH_CONTEXT}}";
const USER_INPUT_PLACEHOLDER = "{{USER_INPUT}}";
const FIELD_GUIDANCE_PLACEHOLDER = "{{FIELD_GUIDANCE}}";
const REVIEWER_REVISION_PLACEHOLDER = "{{REVIEWER_REVISION}}";
const INGEST_SCOPE_PLACEHOLDER = "{{INGEST_SCOPE}}";
// Domain scope rules from the schema (formatScopeGuidance()).
const SCOPE_GUIDANCE_PLACEHOLDER = "{{SCOPE_GUIDANCE}}";
// Project prose from the schema's `projectGuidance` (formatProjectGuidance()), in the extraction and answer prompts.
const PROJECT_GUIDANCE_PLACEHOLDER = "{{PROJECT_GUIDANCE}}";
// The types that occur in a graph job's neighbourhood, with their descriptions (formatTypesInUse()).
const NEIGHBORHOOD_TYPES_PLACEHOLDER = "{{NEIGHBORHOOD_TYPES}}";

// Conditional blocks for the scope switches: {{#SCOPE_NODES}}...{{/SCOPE_NODES}} is kept when node scopes are
// on, {{^SCOPE_NODES}}...{{/SCOPE_NODES}} when they are off; the same for SCOPE_RELATIONS.
const SCOPE_SECTIONS: Record<string, ScopeKind> = { SCOPE_NODES: "node", SCOPE_RELATIONS: "relation" };
const SCOPE_SECTION_PATTERN = /\{\{([#^])(SCOPE_NODES|SCOPE_RELATIONS)\}\}\r?\n?([\s\S]*?)\{\{\/\2\}\}\r?\n?/g;

export function renderScopeSections(template: string): string {
	return String(template).replace(SCOPE_SECTION_PATTERN, (match: string, mode: string, name: string, body: string) => (
		(mode === "#") === scopeEnabled(SCOPE_SECTIONS[name] ?? "node") ? body : ""
	));
}

function readPrompt(filePath: string | undefined, fallback: string): string {
	if (!filePath || !fs.existsSync(filePath)) {
		return fallback;
	}

	return fs.readFileSync(filePath, "utf8").trim();
}

export function loadPrompts(config: Pick<MindMeshConfig, "schema" | "prompts">): Prompts {
	const graphSchema = loadGraphSchema(config);
	const schemaCatalog = formatSchemaCatalog(graphSchema);
	const fieldGuidance = formatFieldGuidance(graphSchema);
	const prompts = config.prompts ?? {};
	const extractionSystemPath = prompts.extractionCustomSystemPath;
	const extractionSystemFallback = "Extract graph nodes and relations using the custom line syntax.";
	const answerSystemTemplate = readPrompt(
		prompts.answerSystemPath,
		"Answer using only the supplied graph context.",
	);
	const extractionSystemTemplate = readPrompt(
		extractionSystemPath,
		extractionSystemFallback,
	);

	return {
		extractionSystem: renderScopeSections(extractionSystemTemplate)
			.replaceAll(GRAPH_SCHEMA_PLACEHOLDER, schemaCatalog)
			.replaceAll(FIELD_GUIDANCE_PLACEHOLDER, fieldGuidance)
			.replaceAll(SCOPE_GUIDANCE_PLACEHOLDER, formatScopeGuidance(graphSchema))
			.replaceAll(PROJECT_GUIDANCE_PLACEHOLDER, formatProjectGuidance(graphSchema))
			.replaceAll(EXISTING_GRAPH_CONTEXT_PLACEHOLDER, "No existing graph context was retrieved.")
			.replaceAll(USER_INPUT_PLACEHOLDER, "")
			.replaceAll(INGEST_SCOPE_PLACEHOLDER, formatIngestScope(""))
			.replaceAll(REVIEWER_REVISION_PLACEHOLDER, ""),
		extractionSystemTemplate,
		answerSystem: buildAnswerSystemPrompt(answerSystemTemplate, graphSchema),
		answerSystemTemplate,
		contextFormat: readPrompt(
			prompts.contextFormatPath,
			"Format graph context compactly.",
		),
		jobScannerSystem: readPrompt(
			prompts.jobScannerSystemPath,
			"Inspect the graph neighborhood for quality issues and cite node or relation IDs.",
		),
		jobNuggetSystem: readPrompt(
			prompts.jobNuggetSystemPath,
			"Write one concise knowledge nugget from the graph neighborhood.",
		),
		graphSchema,
	};
}

function renderTemplate(template: string, values: Record<string, unknown>): string {
	return Object.entries(values).reduce(
		(rendered, [placeholder, value]) => rendered.replaceAll(placeholder, String(value ?? "")),
		template,
	);
}

export function buildExtractionPrompt(template: string, {
	graphSchema,
	existingGraphContext = "No existing graph context was retrieved.",
	userInput = "",
	scope = "",
	reviewerRevision = null,
}: {
	graphSchema: GraphSchema;
	existingGraphContext?: string;
	userInput?: string;
	scope?: string;
	reviewerRevision?: ReviewerRevision | null;
}): string {
	return renderTemplate(renderScopeSections(template), {
		[GRAPH_SCHEMA_PLACEHOLDER]: formatSchemaCatalog(graphSchema),
		[FIELD_GUIDANCE_PLACEHOLDER]: formatFieldGuidance(graphSchema),
		[SCOPE_GUIDANCE_PLACEHOLDER]: formatScopeGuidance(graphSchema),
		[PROJECT_GUIDANCE_PLACEHOLDER]: formatProjectGuidance(graphSchema),
		[EXISTING_GRAPH_CONTEXT_PLACEHOLDER]: existingGraphContext,
		[INGEST_SCOPE_PLACEHOLDER]: formatIngestScope(scope),
		[USER_INPUT_PLACEHOLDER]: userInput,
		[REVIEWER_REVISION_PLACEHOLDER]: formatReviewerRevision(reviewerRevision),
	});
}

// The scope chosen for this input (ingest picker, MCP `scope`, or the proposal's stored scope on regeneration).
// It frames the reasoning only; the retrieved context is not filtered by it. Empty when node scopes are off.
export function formatIngestScope(scope: string): string {
	if (!scopeEnabled("node")) {
		return "";
	}
	if (!scope) {
		return "Selected scope for this input: none. Set a scope only where the input itself states it.";
	}
	return `Selected scope for this input: ${scope}. Read the input as knowledge of that scope, in each dimension it names. Existing graph context covers every scope; each node shows its own.`;
}

// Section appended when a HITL reviewer regenerates a proposal; empty for normal ingestion.
export function formatReviewerRevision(reviewerRevision: ReviewerRevision | null | undefined): string {
	const reviewerNotes = String(reviewerRevision?.reviewerNotes ?? "").trim();
	const previousProposal = String(reviewerRevision?.previousProposal ?? "").trim();
	if (!reviewerNotes && !previousProposal) {
		return "";
	}

	return [
		"REVIEWER REVISION",
		"A human reviewer checked an earlier proposal for the new user input above and wants it regenerated.",
		"Produce the COMPLETE revised proposal, not a diff, using exactly the same output syntax and demarcators.",
		"Reviewer notes have the highest priority: they override the extraction defaults above, but never the schema or the output syntax.",
		"Treat the previous proposal as the baseline: keep its records unchanged unless the reviewer notes ask for a change.",
		"",
		"Reviewer notes:",
		reviewerNotes || "(none)",
		"",
		"Previous proposal:",
		previousProposal || "(none)",
	].join("\n");
}

// A graph job's system prompt (prompts/job-*.md) for one neighbourhood. Each job prompt file chooses what it gets by
// the placeholders it uses: the schema sections extraction uses (filled by the same formatters, so a job never
// describes the schema differently) and the types that occur in the neighbourhood. Rendered per job, so a schema edit
// applies at once.
export function buildJobSystemPrompt(template: string, graphSchema: GraphSchema, typesInUse: { nodeTypes?: string[]; relationTypes?: string[] } = {}): string {
	return renderTemplate(renderScopeSections(template), {
		[PROJECT_GUIDANCE_PLACEHOLDER]: formatProjectGuidance(graphSchema),
		[GRAPH_SCHEMA_PLACEHOLDER]: formatSchemaCatalog(graphSchema),
		[FIELD_GUIDANCE_PLACEHOLDER]: formatFieldGuidance(graphSchema),
		[SCOPE_GUIDANCE_PLACEHOLDER]: formatScopeGuidance(graphSchema) || "- No project-specific scope rules.",
		[NEIGHBORHOOD_TYPES_PLACEHOLDER]: formatTypesInUse(graphSchema, typesInUse),
	});
}

// The Ask system prompt with the schema's project guidance. Rendered per question, so a schema edit applies at once.
export function buildAnswerSystemPrompt(template: string, graphSchema: GraphSchema): string {
	return String(template).replaceAll(PROJECT_GUIDANCE_PLACEHOLDER, formatProjectGuidance(graphSchema));
}

export function buildExtractionSystemPrompt(template: string, graphSchema: GraphSchema): string {
	return buildExtractionPrompt(template, { graphSchema });
}

import type { McpServer, ToolCallback } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ShapeOutput, ZodRawShapeCompat } from "@modelcontextprotocol/sdk/server/zod-compat.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import * as z from "zod/v4";

import type { MindMesh } from "../../bootstrap/createMindMesh.ts";
import type { Capabilities } from "../../core/capabilities.ts";
import type { SearchSettings } from "../../core/search/searchSettings.ts";
import type { MatchedBy } from "../../core/contracts/records.ts";
import { scopeDimensions, scopeEnabled } from "../../core/contracts/scope.ts";
import type { ScopeDimension, ScopeInput } from "../../core/contracts/scope.ts";
import type { ProposalListItem } from "../../core/proposals/proposalViews.ts";
import type { GraphSchema } from "../../core/schema/graphSchema.ts";

// What every MCP tool file shares: registration with error mapping, tool annotations, the scope arguments
// (built once from the schema when the server is built), and small result formatters.

export const RECORD_BLOCK = "the complete pipe-delimited record block, including the <start#$#$> and </end#$#$> markers";

// Tool annotations (hints for the client). Read tools only look; nothing outside MindMesh is reached.
export const READ_ONLY_TOOL: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
export const DECISION_TOOL: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };

export type ToolArgs<Shape extends ZodRawShapeCompat> = ShapeOutput<Shape> & { scope?: ScopeInput; author?: string };
export type ToolHandler<Shape extends ZodRawShapeCompat> = (args: ToolArgs<Shape>) => Promise<unknown>;

function textContent(value: unknown): CallToolResult {
	return {
		content: [
			{
				type: "text",
				text: typeof value === "string" ? value : JSON.stringify(value, null, 2),
			},
		],
	};
}

// Short reference shown on HITL cards, e.g. "hitl:muzxnk3c:d964dbbae577" -> "#d964db".
export function hitlShortRef(id: string | null | undefined): string | null {
	return id ? `#${(String(id).split(":").pop() ?? "").slice(0, 6)}` : null;
}

export function toolError(toolName: string, error: unknown): McpError {
	const message = `${toolName} failed: ${error instanceof Error ? error.message : String(error)}`;
	const status = Number((error as { status?: unknown } | null)?.status);
	return new McpError(status === 400 || status === 404 ? ErrorCode.InvalidParams : ErrorCode.InternalError, message);
}

// Short list form of a pending proposal, shared by search_proposals and list_proposals.
export function proposalSummary(item: ProposalListItem & { distance?: number | null; matchedBy?: MatchedBy[] }) {
	return {
		ref: hitlShortRef(item.id),
		id: item.id,
		verified: false,
		author: item.userName,
		source: item.source,
		scope: item.scope || "",
		createdAt: item.createdAt,
		inputPreview: item.inputPreview,
		counts: {
			nodes: item.nodeCount,
			relations: item.relationCount,
			nodeDeletes: item.nodeDeleteCount,
			relationDeletes: item.relationDeleteCount,
			typeSuggestions: item.schemaSuggestionCount,
		},
		signals: { ambiguity: item.ambiguityCount, contradiction: item.contradictionCount },
		reviewerNotes: item.reviewerNotes,
		...(item.matchedBy ? { matchedBy: item.matchedBy, distance: item.distance } : {}),
	};
}

export function compactNode(node: { id: string; label: string; type: string; scope?: string[] }) {
	return { id: node.id, label: node.label, type: node.type, scope: node.scope ?? [] };
}

export function payloadCounts(graphPayload: {
	nodes?: unknown[];
	relations?: unknown[];
	nodeDeletes?: unknown[];
	relationDeletes?: unknown[];
	schemaSuggestions?: { nodeTypes?: unknown[]; relationshipTypes?: unknown[] };
}) {
	return {
		nodes: graphPayload.nodes?.length ?? 0,
		relations: graphPayload.relations?.length ?? 0,
		nodeDeletes: graphPayload.nodeDeletes?.length ?? 0,
		relationDeletes: graphPayload.relationDeletes?.length ?? 0,
		typeSuggestions: (graphPayload.schemaSuggestions?.nodeTypes?.length ?? 0) + (graphPayload.schemaSuggestions?.relationshipTypes?.length ?? 0),
	};
}

// Scope arguments: an object with one value per dimension declared in the schema when the server is built
// (a "bu:roofing;module:warranty" string when the schema declares none). They exist only for the kinds of scope
// switched on in config (scope.nodes, scope.relations).
export interface ScopeArguments {
	nodeScopes: boolean;
	scopeArgument(required: boolean): z.ZodType;
	scopeFilter: ZodRawShapeCompat;
	relationScopeFilter: ZodRawShapeCompat;
	ingestScope: ZodRawShapeCompat;
	// " (bu (roofing, electrical); module)" for the server instructions, or "".
	scopeSummary: string;
}

export function scopeArguments(schema: GraphSchema): ScopeArguments {
	const nodeScopes = scopeEnabled("node");
	const dimensions = scopeDimensions(schema, "node");
	const dimensionText = (dimension: ScopeDimension): string => `${dimension.name}${dimension.allowedValues ? ` (${dimension.allowedValues.join(", ")})` : ""}`;
	const scopeArgument = (required: boolean) => {
		if (!dimensions) {
			const text = z.string().describe("Scope as \"dimension:value;dimension:value\", one value per dimension.");
			return required ? text : text.optional();
		}
		return z.object(Object.fromEntries(dimensions.map((dimension) => {
			const value = z.string().describe(`One ${dimensionText(dimension)} value${required ? ", or \"\" for none" : ""}.`);
			return [dimension.name, required ? value : value.optional()];
		})));
	};
	const filterArgument = scopeArgument(false).optional().describe("Scope filter, one value per dimension: keeps items that state that value, or no value, in each given dimension. Omit for no filter.");
	// Typed as raw shapes so the tools that spread them stay valid input schemas when scopes are off.
	const scopeFilter: ZodRawShapeCompat = nodeScopes ? { scope: filterArgument } : {};
	const relationScopeFilter: ZodRawShapeCompat = scopeEnabled("relation") ? { scope: filterArgument } : {};
	const ingestScope: ZodRawShapeCompat = nodeScopes
		? { scope: scopeArgument(true).describe("The scope the text belongs to, one value per dimension; it frames the extraction, it does not filter the context. Required: for each dimension the user has not given, ask them before calling; pass \"\" only when they say it does not apply.") }
		: {};
	const scopeSummary = dimensions ? ` (${dimensions.map(dimensionText).join("; ")})` : "";
	return { nodeScopes, scopeArgument, scopeFilter, relationScopeFilter, ingestScope, scopeSummary };
}

// The person a proposal comes from. With a name in config.mcp.userName the server uses it and the tools take no
// `author`; without one `author` is required, so no proposal is stored under a default name.
export interface ProposalAuthor {
	asksUser: boolean;
	authorArgument(description: string): ZodRawShapeCompat;
	authorName(author: string | undefined): string;
}

const NAME_NEEDED = "A proposal needs the name of the person it comes from. Ask the user what name to use, then call again with it as `author`.";
// What an agent sends when it has no name to send.
const PLACEHOLDER_NAMES = new Set(["agent", "ai", "assistant", "mcp-agent", "the user", "unknown", "user"]);

export function proposalAuthor(configuredName: string | undefined): ProposalAuthor {
	const userName = String(configuredName ?? "").trim();
	return {
		asksUser: !userName,
		authorArgument: (description): ZodRawShapeCompat => {
			if (userName) {
				return {};
			}
			return { author: z.string({ error: NAME_NEEDED }).describe(`${description} Required: the name the user gave you in this chat. If they have not given one, ask them; never guess it or use your own.`) };
		},
		authorName: (author) => {
			const name = userName || String(author ?? "").trim();
			if (!name || (!userName && PLACEHOLDER_NAMES.has(name.toLowerCase()))) {
				throw Object.assign(new Error(NAME_NEEDED), { status: 400 });
			}
			return name;
		},
	};
}

// Which searches run (config.json search.bm25 / search.vector), for tool descriptions: an agent has to know that a
// synonym finds nothing by words, and that an exact code can be missed by meaning.
export type SearchSwitches = Pick<SearchSettings, "bm25" | "vector">;

export function searchedBy({ bm25, vector }: SearchSwitches): string {
	return [bm25 && "by words", vector && "by meaning"].filter(Boolean).join(" and ");
}

// What a tool file needs to register its tools.
export interface ToolContext {
	services: MindMesh;
	search: SearchSwitches;
	capabilities: Capabilities;
	scopes: ScopeArguments;
	author: ProposalAuthor;
	registerTool<Shape extends ZodRawShapeCompat>(name: string, annotations: ToolAnnotations, title: string, description: string, inputSchema: Shape, handler: ToolHandler<Shape>): void;
	readTool<Shape extends ZodRawShapeCompat>(name: string, title: string, description: string, inputSchema: Shape, handler: ToolHandler<Shape>): void;
}

// Registration helpers bound to one server: a handler's result becomes JSON text, its error an MCP error.
export function toolRegistrar(server: McpServer): Pick<ToolContext, "registerTool" | "readTool"> {
	function registerTool<Shape extends ZodRawShapeCompat>(name: string, annotations: ToolAnnotations, title: string, description: string, inputSchema: Shape, handler: ToolHandler<Shape>): void {
		const callback = async (args: ToolArgs<Shape>): Promise<CallToolResult> => {
			try {
				return textContent(await handler(args));
			} catch (error) {
				throw toolError(name, error);
			}
		};
		server.registerTool(name, { title, description, inputSchema, annotations }, callback as unknown as ToolCallback<Shape>);
	}

	const readTool = <Shape extends ZodRawShapeCompat>(name: string, title: string, description: string, inputSchema: Shape, handler: ToolHandler<Shape>): void =>
		registerTool(name, READ_ONLY_TOOL, title, description, inputSchema, handler);

	return { registerTool, readTool };
}

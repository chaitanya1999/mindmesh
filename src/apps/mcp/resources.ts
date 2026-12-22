import { ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";

import type { MindMesh } from "../../bootstrap/createMindMesh.ts";
import { readEditableGraphSchema } from "../../core/schema/graphSchema.ts";

// Read-only MCP resources: the schema file, a graph preview, pending proposals, one node, one relation.

const DEFAULT_GRAPH_LIMIT = 150;
const DEFAULT_HITL_LIMIT = 100;

export function registerResources(server: McpServer, { config, graphStore, vectorStore }: MindMesh): void {
	function handleResourceError(error: unknown): never {
		if (error instanceof McpError) {
			throw error;
		}
		throw new McpError(ErrorCode.InternalError, error instanceof Error ? error.message : String(error));
	}

	server.registerResource(
		"graph-schema",
		"mindmesh://schema",
		{
			title: "Graph Schema",
			description: "Editable MindMesh graph schema (approved node types, relationship types, property descriptors).",
			mimeType: "application/json",
		},
		async (uri) => {
			try {
				const editable = readEditableGraphSchema(config);
				return {
					contents: [{ uri: uri.toString(), mimeType: "application/json", text: editable.formattedJson }],
				};
			} catch (error) {
				return handleResourceError(error);
			}
		},
	);

	server.registerResource(
		"graph-preview",
		"mindmesh://graph",
		{
			title: "Graph Preview",
			description: `Latest capped graph preview (up to ${DEFAULT_GRAPH_LIMIT} nodes and their relations).`,
			mimeType: "application/json",
		},
		async (uri) => {
			try {
				const graph = await graphStore.getGraphPreview(DEFAULT_GRAPH_LIMIT);
				return {
					contents: [{ uri: uri.toString(), mimeType: "application/json", text: JSON.stringify(graph, null, 2) }],
				};
			} catch (error) {
				return handleResourceError(error);
			}
		},
	);

	server.registerResource(
		"hitl-notes",
		"mindmesh://hitl/notes",
		{
			title: "Pending HITL Notes",
			description: `Summary of pending HITL ingestion proposals (up to ${DEFAULT_HITL_LIMIT}).`,
			mimeType: "application/json",
		},
		async (uri) => {
			try {
				if (typeof vectorStore.listHitlNotes !== "function") {
					throw new McpError(ErrorCode.InternalError, "The configured vector store does not support HITL notes.");
				}
				const notes = await vectorStore.listHitlNotes({ status: "pending", limit: DEFAULT_HITL_LIMIT });
				return {
					contents: [{ uri: uri.toString(), mimeType: "application/json", text: JSON.stringify(notes, null, 2) }],
				};
			} catch (error) {
				return handleResourceError(error);
			}
		},
	);

	server.registerResource(
		"graph-node",
		new ResourceTemplate("mindmesh://nodes/{nodeId}", { list: undefined }),
		{
			title: "Graph Node",
			description: "A single graph node by node ID (e.g. node:booking_screen).",
			mimeType: "application/json",
		},
		async (uri, variables) => {
			try {
				const nodeId = String(Array.isArray(variables.nodeId) ? variables.nodeId[0] : variables.nodeId ?? "");
				const node = await graphStore.getNode(nodeId);
				if (!node) {
					throw new McpError(ErrorCode.InvalidParams, `Node not found: ${nodeId}`);
				}
				return {
					contents: [{ uri: uri.toString(), mimeType: "application/json", text: JSON.stringify(node, null, 2) }],
				};
			} catch (error) {
				return handleResourceError(error);
			}
		},
	);

	server.registerResource(
		"graph-relation",
		new ResourceTemplate("mindmesh://relations/{relationId}", { list: undefined }),
		{
			title: "Graph Relation",
			description: "A single graph relation by relation ID (e.g. rel:xxxxxxxxxxxx).",
			mimeType: "application/json",
		},
		async (uri, variables) => {
			try {
				const relationId = String(Array.isArray(variables.relationId) ? variables.relationId[0] : variables.relationId ?? "");
				const relation = await graphStore.getRelation(relationId);
				if (!relation) {
					throw new McpError(ErrorCode.InvalidParams, `Relation not found: ${relationId}`);
				}
				return {
					contents: [{ uri: uri.toString(), mimeType: "application/json", text: JSON.stringify(relation, null, 2) }],
				};
			} catch (error) {
				return handleResourceError(error);
			}
		},
	);
}

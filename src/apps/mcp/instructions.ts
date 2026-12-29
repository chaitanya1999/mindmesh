import type { Capabilities } from "../../core/capabilities.ts";
import type { ScopeArguments, SearchSwitches } from "./toolSupport.ts";

// The server instructions an agent reads on connect. They name only the tools this server registered.
export function serverInstructions({ capabilities, scopes, search, asksUserName, allowReviewDecisions }: {
	capabilities: Capabilities;
	scopes: Pick<ScopeArguments, "nodeScopes" | "scopeSummary">;
	search: SearchSwitches;
	asksUserName: boolean;
	allowReviewDecisions: boolean;
}): string {
	const { nodeScopes, scopeSummary } = scopes;
	const deeperTools = [
		"search_nodes",
		"search_relations",
		"get_node",
		"explore_graph",
		capabilities.paths && "find_paths",
		capabilities.cypher && "query_cypher",
	].filter((name): name is string => Boolean(name)).map((name) => `\`${name}\``);
	return [
		"MindMesh is a human-reviewed knowledge graph. Approved facts are in the graph; new knowledge becomes a pending proposal that a person reviews.",
		"",
		`Questions: start with \`search_context\`; use ${deeperTools.slice(0, -1).join(", ")}, and ${deeperTools.at(-1)} to go deeper. Cite node and relation ids. Pending proposals (\`search_proposals\`, includePending) are unverified: keep them separate from approved facts.`,
		!search.vector ? "This server searches by words only: a synonym or a description finds nothing. When results miss something, search again with other names and wordings." : "",
		!search.bm25 ? "This server searches by meaning only: an exact name or code can be missed. Look those up with `search_nodes` and match \"text\"." : "",
		nodeScopes
			? "Ingestion: `get_ingest_prompt` with the user's text and its scope (ask the user for the scope if they did not give it), look up any entity it did not retrieve, extract records, then `submit_ingest` with the same scope."
			: "Ingestion: `get_ingest_prompt` with the user's text, look up any entity it did not retrieve, extract records, then `submit_ingest`.",
		nodeScopes ? `Scope: nodes can carry a scope in independent dimensions${scopeSummary}, a list such as ["region:emea", "team:billing"]; a dimension a node does not state is unknown and matches every filter. When the user works on one scope, pass it as \`scope\` to the search tools; search without it when filtered results miss something.` : "",
		asksUserName ? "Name: every proposal carries the name of the person it comes from. Ask the user for it once per chat, before the first `submit_ingest` or `submit_regeneration`, and pass it as `author` each time. Use only a name the user gave you; never guess one or use your own." : "",
		"Graph jobs: `get_job_prompt` prepares a scanner (quality risks) or nugget (one piece of knowledge to revisit) prompt around a node; run it yourself and show the result.",
		"Reviewing: `list_proposals` and `get_proposal`; `save_reviewer_notes`; regenerate with `get_regenerate_prompt` then `submit_regeneration`.",
		allowReviewDecisions
			? "Decisions: `approve_proposal` and `reject_proposal` are enabled. Use them only when the user explicitly asks for that proposal."
			: "Decisions: approving and rejecting are done by a person in the MindMesh HITL UI (not available over MCP on this server).",
		"Proposals are named by id or short ref such as #d964db.",
	].filter(Boolean).join("\n");
}

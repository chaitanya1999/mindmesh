import * as z from "zod/v4";

import { JOB_TYPES } from "../../../core/jobs/kgJobsService.ts";
import { compactNode } from "../toolSupport.ts";
import type { ToolContext } from "../toolSupport.ts";

// Graph jobs over MCP: MindMesh prepares the same prompts the web jobs send to the server LLM, and the agent
// runs them. The result is plain text for the user; nothing is stored.

const JOB_INSTRUCTIONS = [
	"1. Treat `systemPrompt` as your instructions and answer `prompt`.",
	"2. Use only the neighbourhood in `prompt`; cite node and relation ids.",
	"3. Show the result to the user. MindMesh does not store job results.",
	"4. To act on a finding, propose the change through `get_ingest_prompt` and `submit_ingest`; it goes to review like any other proposal.",
].join("\n");

export function registerJobTools({ services, readTool }: ToolContext): void {
	const { graphReadService, jobsService } = services;

	readTool(
		"get_job_prompt",
		"Get Job Prompt",
		[
			"Prepares a graph job for you to run: \"scanner\" looks for quality risks in a node's neighbourhood (contradictions, possible duplicates, missing or vague information), \"nugget\" writes one short piece of knowledge from it to revisit. ",
			"Returns the job's system prompt and its prompt with the neighbourhood of the given node (or a random node) filled in, the same prompts the MindMesh web UI sends to its own LLM. Run them yourself and show the result; nothing is stored.",
		].join(""),
		{
			job: z.enum(JOB_TYPES as [string, ...string[]]).describe("scanner or nugget."),
			node: z.string().optional().describe("Start node id (node:...) or exact name. Omit for a random node."),
			depth: z.number().int().min(0).max(4).optional().describe("Hops of neighbourhood around the node, 0-4. Default 2."),
		},
		async ({ job, node, depth }) => {
			const nodeId = node ? (await graphReadService.requireNode(node)).id : "";
			const prepared = await jobsService.prepareJob({ jobType: job, depth: depth ?? 2, nodeId });
			return {
				job: prepared.jobType,
				anchorNode: compactNode(prepared.anchorNode),
				depth: prepared.depth,
				neighbourhood: { nodes: prepared.graph.nodes?.length ?? 0, relations: prepared.graph.relations?.length ?? 0 },
				systemPrompt: prepared.systemPrompt,
				prompt: prepared.prompt,
				instructions: JOB_INSTRUCTIONS,
			};
		},
	);
}

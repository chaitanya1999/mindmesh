# CLAUDE.md

Instructions for Claude Code in the MindMesh repository.

## Memory Bank

The project briefing is imported below and is always in context:

@MEMORY_BANK/core.md

Use the rest of the memory bank like this:

- At the start of every task, read `MEMORY_BANK/activeContext.md`. When the user asks to resume or pick up planned work, read `MEMORY_BANK/roadmap.md`. For any task larger than a quick fix, replace its "Current Task" section with the goal, plan, files, and done-when criteria before writing code.
- Before changing a pathway, read its entry in `MEMORY_BANK/codeMap.md` to find the entry points and files instead of searching the repo from scratch.
- `README.md` is the full reference for behavior. Read the section named in the codeMap entry, not the whole file.
- At the end of a task, update `activeContext.md` (Last Completed, Open Follow-Ups).

Keep the docs single-sourced. Never copy the same fact into two files:

| Change | Update |
|---|---|
| Behavior, data model, API, config, commands | `README.md` |
| Files, functions, or call chains moved or added | `MEMORY_BANK/codeMap.md`; `docs/architecture.md` when a file is added or moved, or an import crosses a layer |
| A hard rule or a design reason | `MEMORY_BANK/core.md` |
| Task progress | `MEMORY_BANK/activeContext.md` |
| Future work with an agreed direction | `MEMORY_BANK/roadmap.md` |
| A known limitation accepted for now (and its removal once fixed) | `docs/knownIssues.md` |

`TODO.md` is the user's personal scratch list. Do not edit it.

Before finishing, check that every doc you touched still matches the code.

## Git

- Do not commit or push unless the user asks.
- When the work belongs to a roadmap item, put its id in the branch name and end each commit message with a `Roadmap:` line giving the id and title (for example `Roadmap: MM-008 Full-text (BM25) search`). In replies and docs, always write a roadmap item's id and title together. The convention is in `MEMORY_BANK/roadmap.md`.
- Never stage `config.json`, `claude-chat.md`, or `mindmesh-v2-handoff.md`; they are local-only.
- `src/apps/web/app.bundle.js` is a build output and gitignored; `npm run kg:web` builds it before starting the server. Run `npm run kg:web:build` to check that UI changes bundle.
- `config.json` and `config.replacements.json` are gitignored local files; changes to the config shape go in `config.example.json`.
- End commit messages with the attribution line given by the session, if any.

## Testing

- `npm test` and `npm run typecheck` need no services; `kg:test-db` and `kg:test-llm` need the configured stores and LLM, `test:neo4j` (after a change to a graph store) the configured Neo4j.
- TypeScript: Node runs `.ts` files by type stripping and `tsc` only checks (`npm run typecheck`, strict). Use only erasable syntax (no `enum`, `namespace`, constructor parameter properties), `import type` for type-only imports, and `.ts` extensions in relative imports. Run `npm run typecheck` with the tests.
- `npm test` runs `test/*.test.ts` with `node:test`: the real web app (`createApp`) and MCP server (`createMcpServer`) over `test/helpers/memoryStores.ts` (the real `SqliteGraphStore` in memory, and the real `ChromaVectorStore` on a fake Chroma client). Tests of one service path over hand-written fake stores use `test/helpers/fakeServices.ts`. No test reads the local `config.json`.
- There is no lint config in the repo. ESLint `no-undef` is the reliable way to catch missing imports in the frontend, because esbuild does not report undefined identifiers.
- When testing against the user's real databases, use throwaway ids (for example `zztest_*`), delete them afterwards, and confirm the graph and HITL counts are unchanged. `node test/mcpSmokeTest.ts` writes throwaway data and cleans it up itself.
- The user's web server runs on port 3000. Start test servers on another port (`KG_WEB_PORT=3100`) and stop them afterwards.
- Scripts that open their own Neo4j session must pass `graph.neo4j.database`; the configured database may not be the default one.

## Environment

- Windows. Bash (Git Bash) and PowerShell are both available.
- Many files use CRLF line endings, and `sed -i` in Git Bash rewrites them to LF. Preserve the existing line endings when editing.

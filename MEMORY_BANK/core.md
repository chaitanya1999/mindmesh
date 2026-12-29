# MindMesh Core Context

Compressed briefing for coding agents. Behavior details live in `README.md`; code locations live in `codeMap.md`. Do not restate either here.

## Purpose

MindMesh is a HITL-gated, schema-governed knowledge graph for institutional knowledge, not a generic RAG pipeline. Contract: **LLMs suggest, humans approve, schema enforces.** Extracted facts become HITL proposals that a reviewer approves, edits, or regenerates with notes before they reach the graph; `auto` mode applies only clean creates and updates.

What sets it apart (owner, 2026-12-26; the comparison with similar tools is in roadmap Background): a person approves every write; the schema grows only through review; the MCP server needs no LLM key, because the agent does the reasoning (many people have a coding agent but no API key); and people use the graph directly (search a node, see what it connects to, recall a forgotten fact), not only agents. Test for every new feature: does it help build or use the reviewed graph? Answering from raw document chunks, or writing facts without review, belongs to other tools.

Implemented: hybrid RAG over full-text search, vectors and the graph (Ask), retrieval-augmented extraction (Ingest), HITL review with reviewer notes and LLM regeneration, an editable schema, scope (business-unit) tagging and filtering, an MCP server for external coding agents, a password-protected admin panel (maintenance, query console, backup), and two on-demand graph jobs (scanner, nugget).

Not implemented (do not assume they exist): scheduled/CRON jobs, knowledge synthesis, decay detection.

## Flows At A Glance

- Ingest: text -> graph + pending HITL context -> LLM extraction -> normalize -> HITL proposal (or apply in `auto` mode).
- Ask: question -> entry nodes (graph store by words + Chroma by meaning, merged by rank) -> graph expansion -> graph context -> LLM answer.
- HITL: pending proposal -> edit / reviewer notes + regenerate -> approve (merge schema types, apply graph, index vectors) or reject.
- MCP: the agent does the reasoning; MindMesh returns context and prompts and stores the results through the same proposal/apply path.
- Web UI: Express APIs + Preact frontend on `/`, `/hitl`, `/schema`, `/jobs`, `/admin`.

Stack: Node.js ES modules in TypeScript (run by type stripping, checked by `tsc`; the Preact frontend stays JavaScript), Express, Preact (NeoVis graph renderer), graph in Neo4j 5.23+ (tested on Community 5.26 and Enterprise 2026.04) or in one SQLite file, ChromaDB, SQLite (`node:sqlite`) for app data, pluggable LLM and embedding providers, MCP over stdio.

## Hard Rules

- Every graph write goes through HITL approval, a direct reviewer edit, or `auto` mode. No silent mutations. The only exception is maintenance (wipe, reindex, vector repair), and only from the password-protected admin panel (audit log; wipes also need password re-entry and a confirmation word) or the CLIs; it still goes through `GraphWriteService` / `HitlService`, except `kg:clear-chroma`, which drops Chroma collections through the Chroma store alone so it works when other settings are broken.
- `auto` mode applies only clean creates and updates. Schema violations, `AMBIGUITY:` / `CONTRADICTION:` signals, and any delete force a HITL proposal; web ingest and MCP share one rule (`reviewReasons()`).
- The graph store (Neo4j or SQLite) is the source of truth for knowledge; the app data store (SQLite, `AppDataStore`) is the source of truth for app data (HITL proposals today, users and spaces later). Chroma holds only derived vectors, rebuildable by `npm run kg:reindex-vectors`: node/relation vectors from the graph, the proposal index from the app data store. Embeddings never go into the app data store. Proposals are the only data that cannot be rebuilt; the admin backup carries them.
- Each store has one fixed search job (owner, 2026-12-27): the graph store searches nodes and relations by words (BM25), the app data store searches proposals by words, the vector store does every search by meaning. The search by words is a required part of the `GraphStore` and `AppDataStore` contracts, because it sits with the store that owns the text and changes in its transaction. Core merges the lists by rank (RRF), never a database, and every number that tunes search is in `config.json`. Each of the two searches can be switched off for a machine that lacks what it needs (`search.vector`: no vector database or embedding model; `search.bm25`: no FTS5), never both; a search that is on and fails is an error, never a silent fallback (owner, 2026-12-28). Searches over the graph go through `GraphSearch`, over proposals through `ProposalStorage.search()`.
- All proposal reads and writes go through `ProposalStorage`: the app data store first, then the proposal index (`test/writeGate.test.ts` enforces it). A proposal change always wins: an index failure is a warning, never an error that undoes or fails the change (owner, 2026-12-24), so a retry never stores a proposal twice; reindex repairs the index. Changes to a SQLite file's tables are new numbered steps at the end of `MIGRATIONS` (app data) or `GRAPH_MIGRATIONS` (graph); never edit a step that has shipped. The word indexes are not steps: they are derived, and refreshed at every start.
- The two graph stores behave the same: a rule for one is a test in `test/helpers/graphStoreContract.ts`, which runs on both. The graph and the app data are two SQLite files, never one (owner, 2026-12-29): either can be replaced without the other, and each counts its own schema version.
- Keep graph writes and vector indexing in sync; index what the graph store stored, not what was sent. All graph writes go through `GraphWriteService`; nothing else calls store write methods (`test/writeGate.test.ts` enforces it).
- Ids are canonical and shared by the graph store and Chroma: `node:<name>`, `rel:<hash of source:relation:target>`, unique in the graph store. Never rename an existing node's `name`; recompute a relation's id when its type or endpoints change. A node type's `namePrefix` is enforced only for new nodes, so existing names stay valid.
- Record `metadata` holds HITL review signals (`AMBIGUITY:` / `CONTRADICTION:`) and exists only in proposals. Never persist it to the graph.
- Relations never create or rewrite nodes. Every endpoint must exist in the graph or have a node record in the same payload; an existing endpoint is only referenced. There are no fallback types: a blank type is a schema violation.
- Scope is a list of `dimension:value` entries on nodes and relations, curated by people. Dimensions (for example `bu`, `module`) and their values come only from the schema's `scope` descriptor; the engine knows no domain rules between dimensions and has no "all units" value (a shared item lists its units; new units are added later through review). A dimension a node does not state is unknown and matches every filter on it. Scope is never derived from a node's name, never stamped automatically from the ingest scope, and an ingest or agent submission that changes a non-empty dimension of an existing node always reaches review. The ingest scope frames the extraction but never filters its context (filtering made the model guess other units' names). Node and relation scopes are switched by config (`scope.nodes`, `scope.relations`); switching off never deletes stored scopes.
- Approved types live only in the schema's `nodeTypes`/`relationshipTypes`. Type suggestions stay in proposals and are merged on approval; never auto-promote them.
- The MCP server never creates an LLM provider. Approve and reject over MCP exist only when `mcp.allowReviewDecisions` is true (default false). `query_cypher` (Neo4j only) stays read-only, enforced by Neo4j (`EXPLAIN` query type `r`, read transaction), never by keyword checks alone. The MCP process writes nothing but protocol messages to stdout.
- Config comes from `config.json` with `{{KEY}}` placeholders resolved from `config.replacements.json` (both local and gitignored); no env-var settings except the web port. Never commit real secrets. Placeholders are replaced in parsed string values, never in raw JSON text.
- Prompt behavior is part of the contract. Update the prompt files and README together.
- Tracked files never identify the owner's organization, client, project or colleagues (no names, systems, vendors, business units, URLs), and never say where, on which machines or for whom the owner uses MindMesh. Write the general case ("a machine without npm packages"). The same holds for commit messages. Prompt files stay project-neutral; project prose lives in the local schema (`projectGuidance`, scope guidance). Examples, tests and docs use the made-up field-service project of `schema/graphSchema.example.json`.

## Design Reasons Worth Keeping

- Extraction prompt order follows recency bias: rules, field guidance, schema, and context come first; `{{USER_INPUT}}` and then `{{REVIEWER_REVISION}}` come last, because the end of the prompt gets the most attention.
- Field guidance has its own `{{FIELD_GUIDANCE}}` placeholder, separate from the type catalog in `{{GRAPH_SCHEMA}}`, so field semantics sit next to the output syntax. `graphSchema.json` is the single source of truth for field meaning.
- When one extraction contains the same node twice, the newer description wins, so later text can correct a bad one. Duplicate relations keep the longer text because they are additive.
- A JSON config with a replacements file replaced env-var precedence because it was simpler to reason about.

## Working Conventions

- Prefer existing service boundaries over new abstractions; for small tasks, change only the relevant pathway. Layers: `src/apps` are the interfaces, `src/bootstrap` wires adapters into the services, `src/core` is the engine (never imports adapters, apps or bootstrap), `src/adapters` talk to outside systems, `src/shared` holds generic helpers that import nothing from the project (`test/layers.test.ts` enforces it); `apps/api/server.ts` / `apps/mcp/server.ts` are transport only; `HitlService` decides whether something may be written; `GraphWriteService` decides how; `IngestionService` extracts. Services are built once in `createMindMesh()` (`src/bootstrap`) and receive their stores and LLM as constructor arguments.
- Behavior changes come with a test in `test/` (`npm test`, no services needed).
- App data writes that depend on the current state put the condition in the write itself (`UPDATE ... WHERE id = ? AND status = 'pending'`) and act on the number of rows it changed, never on an earlier read: in WAL mode a read can see data another process is changing, and only the write sees the latest. A transaction that must read and then write starts with `BEGIN IMMEDIATE`.
- Frontend: keep the existing Preact UI; one component per file under `src/apps/web/components`; `app.bundle.js` is a gitignored build output (`npm run kg:web` builds it). `dist/` is a build output that is committed on purpose, for a machine without npm packages: never edit it by hand, and rebuild it (`npm run build:dist`) only when that machine should get a new version.
- Keep docs single-sourced: behavior -> `README.md`, code locations -> `codeMap.md`, rules -> this file, current task -> `activeContext.md`, planned work -> `roadmap.md`, accepted limitations -> `docs/knownIssues.md`.

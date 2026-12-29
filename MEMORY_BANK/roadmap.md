# MindMesh Roadmap

Planned work that is not started. Each item is written so a fresh session can resume it: goal, why, the design agreed so far, steps, open questions. When an item starts, copy its plan into `activeContext.md`; when it ships, mark it **Done** with its branch and date, and document the result in `README.md` / `codeMap.md`.

The user's own brainstorm list is `TODO.md` (scratch, user-owned; do not edit it). This file collects every planned item and idea from it, from the October v2 planning chat, and from the October architecture review (`AI-Review-2026-10-12.md`, committed for reference), so those notes are not needed to resume work. Refer to items by their id.

Status legend: **In progress** (started; see `activeContext.md`), **Next** (resume this first), **Planned** (direction agreed), **Idea** (needs a decision before planning), **Deferred** (owner chose to wait).

**Item ids (owner, 2026-12-25).** Every item has an id in its heading, `MM-001` onward. Ids are given in the order items are added and are never reused or renumbered; a finished item keeps its id, and an item's place in the file says nothing about its id. Loose ideas in "Ideas Without A Plan Yet" get an id only when they become an item. The numbers in Order are positions, not ids.

- **Id and title together** (owner, 2026-12-26): wherever an item is named for a reader (replies to the owner, docs, `activeContext.md`), write both, for example "MM-008 Full-text (BM25) search". People do not remember which id is which.
- **Branches and commits, from 2026-12-25 on:** the branch carries the id (`feature/MM-008-bm25`), and each commit message ends with a line `Roadmap: MM-008 Full-text (BM25) search` (before the attribution line). `git log --grep MM-008` then lists the item's commits.
- **Work from before 2026-12-25** has no id in its commits. Find it through the branch named in the item's heading: `git log --merges --grep <branch>` gives the merge commit, and `git log <merge>^1..<merge>^2` lists the branch's commits.

---

## Background (from the October v2 planning)

- **Primary use (P1): the owner's own impact analysis.** When a user story is groomed, the owner refreshes knowledge of the impacted area and asks a coding agent (for example Agentforce in VS Code, through MCP) for impact analysis using the graph, to catch indirect functional and technical dependencies they may have forgotten. **P2: the team**, blocked by hosting (no shared server is available yet). The owner may later cover several business-unit projects.
- **Why v1 went unused (diagnosis):** HITL friction (every fact gated, review on a separate page in small cards); precision (colloquial prose gives "commonly true, technically wrong" edges); fear of wipe-and-reingest on schema changes; source starvation (documentation lives in a separate note-taking tool); vectors used only as an entry point; the owner did not understand the code. Since then the code was refactored, tested, documented and is owner-reviewed, so the planned Angular v2 rewrite is replaced by incremental work on v1 unless the owner reopens it (see UI revamp).
- **Usage split:** MCP is the main path (the agent does the LLM work; a server LLM key is hard to get in the owner's main environment). The UI is for seeing and deciding: graph, review, schema, maintenance.
- **Two knowledge layers:** a technical layer (Apex, Aura, LWC, flows, objects, fields and their references) that should be parsed from Salesforce metadata, exact and shared across units; a functional layer (rules, journeys, rationale, defects, unit-specific behavior) extracted from prose with HITL. Functional nodes are unit-specific; technical nodes are shared because there is one artefact. One graph. Vector similarity never creates edges.
- **Positioning (owner, 2026-12-11):** MindMesh is a hybrid GraphRAG product, not a vector RAG one; plenty of vector RAG tools exist. Vectors and full-text search find the entry points; the curated graph carries the knowledge. Retrieval work improves how entry points are found, not how much prose is retrieved.
- **Similar tools (checked 2026-12-26, owner asked).** Graph building that grows piece by piece is becoming common; human approval before writing is not. None of these was found to have a review step before writes:
  - [SelfGraph](https://github.com/hydra-db/selfgraph) (HydraDB): versioned knowledge graphs for AI agents on any graph database (HydraDB, Neo4j, Kuzu); relation limits (`max_count`), contradiction modes (warn by default; `supersede` retires the older fact and keeps its history for as-of queries), recorded and reversible merges (unmerge), ontology terms with synonyms; MCP server.
  - [Graphiti](https://github.com/getzep/graphiti) (Zep): temporal graph for agent memory, built episode by episode; custom entity types and `edge_type_map` (allowed relation types per pair of entity types); MCP server, which as far as known runs its own LLM for extraction.
  - [Cognee](https://docs.cognee.ai/cognee-mcp/): agent memory engine (graph plus vectors, remember / recall / forget), ontologies; MCP server.
  - [Flexible GraphRAG](https://stevereiner.github.io/flexible-graphrag/): document platform (many graph and vector databases, ontologies, connectors with incremental sync); MCP server.
  - [Microsoft GraphRAG](https://microsoft.github.io/graphrag/cli): document indexing with community summaries; an `update` command merges new documents, and community detection then reruns on the whole graph.
  - [AGENTiGraph](https://arxiv.org/abs/2508.02999): research system for building and refining a graph by talking to it, with a visual graph UI (Neo4j).
  - Human-in-the-loop curation exists in research, not as installable tools: [CleanGraph](https://arxiv.org/pdf/2405.03932), [SciKGDash](https://arxiv.org/pdf/2611.41782), E3 Atlas.

  So MindMesh's distinction is the combination in `core.md` Purpose. MCP alone is not a distinction (all of the above except GraphRAG and AGENTiGraph have one); needing no server LLM key is. Endpoint rules, relation limits, fact versioning and merge/unmerge exist elsewhere: MindMesh builds them too, and their items name the tools to learn from first.
- **People use the graph too (owner, 2026-12-26).** Not only agents: opening the graph, searching a node and seeing its connections brings back a fact not revisited for a long time. The UI items (MM-028 Graph exploration, MM-014 UI revamp) serve this.
- **Three deployment scales (owner, 2026-12-11). Individual (one machine, or a locked-down machine where npm packages, database servers and embedding models may be unavailable), team (about 10 people on a shared server), global (a hosted product; distant). One engine for all three; only the store providers and their capabilities differ. Long-term vision: an evolving knowledge-management engine, open-source utility or platform (see Spaces).

## Order (agreed 2026-12-12)

**Done so far** (details in `activeContext.md` and git history): identifying details removed and project guidance from the schema (`2cc5919`, 2026-12-12); Phase 0 cleanup, the Sigma renderer removed and safe schema file writes (`9198fc6`, 2026-12-19); Phase 1 step 1, the folder restructure into `src/core`, `src/adapters`, `src/apps` (branch `refactor/folder-restructure`, 2026-12-19, merged into `master`; layout in README Important Files and codeMap). The two script-style checks moved to `test/` as they are (`test/testParser.ts`, `test/mcpSmokeTest.ts`); splitting them is part of Modularize the backend. On the same branch: the composition root moved to `src/bootstrap/createMindMesh.ts` and generic helpers to `src/shared/`, with `test/layers.test.ts` enforcing the layer rules (2026-12-19). Phase 1 step 2, the backend and tests in TypeScript with store contracts, capabilities and lazy drivers (branch `refactor/typescript`, merged into `master` 2026-12-21). Phase 1 step 3, Modularize the backend (branch `refactor/modularize`, merged into `master` 2026-12-22).

**Phase 1: restructure and TypeScript** (no new features; tests green after every step)

1. ~~Folder restructure (moves only)~~: done.
2. ~~MM-001 Backend TypeScript and store contracts~~: done.
3. ~~MM-002 Modularize the backend~~: done.
4. MM-003 Split `App()` into hooks and pages (only if Preact stays; see MM-014 UI revamp).

Why this order (owner, 2026-12-12): the moves come first because they are mechanical and git keeps each file's history through a pure move. TypeScript comes before the deeper refactor, so the compiler catches broken call sites while services are split; refactoring first and converting afterwards would touch every file twice, the risky time without the safety net.

**Phase 2: features on the new base**

5. MM-004 App data store (SQLite), starting with proposals: first version done (proposals in SQLite); the follow-ups listed in the item remain.
6. ~~MM-031 MCP tools for graph jobs~~: done. The usage test of the web UI and MCP that followed is done too (owner, 2026-12-27).
7. MM-008 Full-text (BM25) search in hybrid retrieval (other names through descriptions, not an aliases field): done.
8. MM-009 SQLite lite store: in progress; the build without `node_modules` is done, the SQLite graph store is next.
9. MM-030 Node mentions in agent chat.
10. MM-021 Relation endpoint rules.

Why this order (owner, 2026-12-26): the machines MindMesh is meant to run on may allow Node but not Neo4j, Chroma, npm installs or a local embedding model. Full-text search is the search that needs none of them; the SQLite store removes the database servers; mentions let an agent pull nodes into its chat directly. Neo4j and Chroma stay supported where they are allowed.

**Phase 3: by need**: MM-035 Long texts beyond the embedding token limit, MM-036 Search relations in Ask and ingest, MM-034 Agentic Ask on the server, MM-032 Question-guided graph expansion, MM-011 Lower HITL friction, MM-028 Graph exploration in the UI, MM-029 Source connectors, MM-022 Node merge and split, MM-025 Maintenance jobs revamp, MM-024 Ranking the expanded neighbourhood, MM-012 Agent skills, MM-013 Sources as truth, MM-023 Fact versioning, MM-014 UI revamp (with MM-015 Frontend TypeScript), MM-016 Users and roles. **Later, low priority**: MM-017 Config revamp (the current config works; includes renaming the `hub` provider to OpenAI-compatible). **Deferred**: MM-018 Edge ordering, MM-019 Spaces, MM-020 Node aliases.

**Alongside, any time:** MM-027 Locked-down machine readiness: before MindMesh runs on such a machine. MM-026 Evaluation set for search and extraction: before tuning MM-008 Full-text search. MM-010 Validate on one real groomed story. It uses the current MCP tools, so it does not wait for the refactor, and its result says which Phase 3 items matter. MM-005 Store contract tests and test revamp: independent of the Phase 2 items (the app data store writes its own tests). MM-033 Browser-driven UI testing: before MM-003 Split `App()` into hooks and pages and MM-014 UI revamp, so their regressions show. MM-006 Concurrency review: before several reviewers or agents work at once (Users and roles), and its proposal part with provenance. MM-007 Logging revamp: any time; best before the next large service change, since it touches every service signature that carries a logger.

---

## MM-001 Backend TypeScript and store contracts: **Done** (branch `refactor/typescript`, merged into `master` 2026-12-21)

**Goal.** The whole backend in TypeScript: server, services, stores, MCP server, CLIs and tests. The frontend is a separate decision tied to the UI framework (see Frontend TypeScript). Store contracts come first, and stores declare what they can do, so new stores (SQLite, JSON) can be written safely and the MCP server, API and UI offer only what the configured stores support.

**Why.** As the code grows, TypeScript is needed for maintainability (owner, 2026-12-11), and the whole backend should be TypeScript, not only the pluggable parts (owner, 2026-12-12). Today the services and MCP tools already call store methods, not Neo4j (the in-memory test store in `test/helpers/memoryStores.ts` runs the whole app without Neo4j or Chroma), but the contract is only a list in the README and every method is assumed to exist.

**Tooling.** Node 24 runs `.ts` files directly (type stripping, checked on v24.18.1), so the server needs no build step; `tsc --noEmit` checks types; esbuild already bundles `.ts` for a single-file build. Only erasable syntax (`erasableSyntaxOnly`: no enums, namespaces or parameter properties), `.ts` extensions in imports (`allowImportingTsExtensions`), `import type`. During the conversion, `allowJs` lets converted and unconverted files import each other. Dev dependencies: `typescript`, `@types/node`, `@types/express`. Script `npm run typecheck`.

**Steps.**

1. Tooling: `tsconfig.json`, `npm run typecheck`, `npm test` picking up `.ts` tests.
2. Contract types: `GraphStore`, `SearchStore` (today's vector store without proposals), `ProposalStore` (today's HITL methods of the vector store), `LlmProvider`, `EmbeddingProvider`, and the record types (node, relation, graph payload, proposal, scope).
3. Capabilities: each store exposes `capabilities` (for example `cypher`, `semanticSearch`, `fullTextSearch`, `paths`, `relationSearch`). Core methods are required; capability methods are optional.
4. `createMcpServer` registers only the tools whose capabilities exist (`query_cypher` needs `cypher`, `search_relations` needs `relationSearch`, ...); the HTTP API answers 501 for the rest and reports capabilities so the UI hides them (admin query console, Cypher tab); the MCP server instructions are built from the capabilities (no fixed "Neo4j + Chroma").
5. Lazy drivers: the provider factories `import()` only the configured provider, so `neo4j-driver`, `chromadb` and the embedding SDKs are needed only when configured (move them to `optionalDependencies`). `createMindMesh()` becomes async; every entry point awaits it.
6. Remaining layer edges (listed in `docs/architecture.md`; the composition root already moved to `src/bootstrap` and generic helpers to `src/shared`, 2026-12-19). Adapters depending on core is the intended direction (they implement what core defines), but only on the domain model: the contract types and the scope rules (`scope.js`) go to `src/core/contracts/`, and adapters import nothing else from core. The LLM providers return raw text and core parses it with `parseGraphExtraction()` (parsing records is domain logic, not transport). `clearChroma.ts` goes through the vector store instead of the `chromadb` client. Tighten `test/layers.test.ts` to match.
7. Convert the rest, one module per commit (adapters, core, apps, then tests): rename to `.ts`, add types against the contracts, fix imports. No behavior change.

**Done when.** No `.js` left in the backend or tests; `npm test` and `npm run typecheck` pass; a test proves a store without `cypher` hides `query_cypher`; the MCP tool list is unchanged for Neo4j + Chroma; no adapter imports from core except `src/core/contracts/`; README (Provider Interfaces, commands), codeMap and `docs/architecture.md` updated.

---

## MM-002 Modularize the backend: **Done** (branch `refactor/modularize`, merged into `master` 2026-12-22; steps and checks in `activeContext.md`)

**Goal.** Split the large backend files into smaller modules with one job each, with the compiler's help. `MODULARIZE EVERYTHING` in `TODO.md`.

**Split by job, not by size (owner, 2026-12-22).** A file is split when it mixes unrelated jobs; a long file whose parts belong together stays whole. Assessment of the candidates (line counts on 2026-12-21):

- `test/testParser.ts` (1,135): a script of unnamed asserts outside `npm test`; becomes named `test/*.test.ts` files and is deleted (`TESTS` in `TODO.md`). `test/mcpSmokeTest.ts` stays (live check).
- `graphPayload.ts` (883): split into normalization, the pipe record syntax (both directions) and property constraints; the duplicated id helpers merge into one module.
- `hitlService.ts` (1,261): the class stays (one proposal lifecycle, one write-decision point); the pending-overlay preview, list summaries and form-record helpers move out.
- `apps/mcp/server.ts` (827): one function registering every tool; split into instructions, tool support, three tool groups and resources.
- `apps/api/server.ts` (619): only uploads, HITL routes and graph routes move out; one file per area would be too fragmented.
- `neo4jGraphStore.ts` (1,051): one job (the `GraphStore` contract in Cypher); only the record conversion moves out, methods are grouped.
- `chromaVectorStore.ts` (707): left for App data store, which moves its proposal part out.

**Rules.** No behavior change; one split per commit; `npm test` and `npm run typecheck` after each. Service boundaries stay as in `core.md` (transport, `HitlService`, `GraphWriteService`, `IngestionService`). Update codeMap in the same commits.

**Done when.** No backend file mixes unrelated jobs; MCP tool list, API routes and test results unchanged; live smoke test (`node test/mcpSmokeTest.ts`) passes against the real stores.

**Result.** All six steps done, plus one `httpError()` helper in `src/shared/` instead of six copies. `testParser.ts` became ten `test/*.test.ts` files; `graphPayload.ts` 883 -> 426 (+ `recordSyntax.ts`, `propertyConstraints.ts`, `core/graph/graphIdentity.ts`); `hitlService.ts` 1,261 -> 908; MCP `server.ts` 828 -> 89; API `server.ts` 618 -> 250; `neo4jGraphStore.ts` 1,048 -> 971 (+ `neo4jRecords.ts`). MCP output and API routes and responses byte-identical before and after; 243 tests pass; live smoke test passed with counts unchanged.

---

## MM-003 Split `App()` into hooks and pages: **Planned**

**Goal.** `src/apps/web/app.js` (before the folder restructure `src/apps/web/app.js`) still holds a ~1,700-line `App()` with about 40 `useState` hooks and 50 handlers for every route. Components were already moved into one file each (commit `5a1fefd`); this is the second phase. `MODULARIZE EVERYTHING` in `TODO.md`.

**Only if Preact stays** (see UI revamp); a new framework replaces this work.

**Why.** The owner must be able to read and own the frontend. A single huge component makes every HITL or UI change risky.

**Target structure** (inside `src/apps/web`):

```text
app.js                     render(<App/>) + route switch only (~40 lines)
config/constants.js        limits, storage keys, routes, welcome messages (from the top of app.js)
hooks/
  useGraph.js              graph, loadGraph, selection, focus, highlight
  useGraphMutations.js     save/create/delete node and relation (main and HITL direct variants)
  useSearch.js             client and server search
  useAskChat.js            ask messages, session memory, runAsk
  useIngest.js             ingest text/files, runIngest
  useHitlDraft.js          selected note, edited response, original response, dirty flag, draft CRUD
  useJobs.js               job state, runJob
  useWorkspaceResize.js    divider drag/keyboard/snap/reset
  useUserName.js           workspace user name and HITL reviewer name
lib/pipelineDraft.js       pipeline editing helpers still in app.js (updatePipelineNode, ...);
                           merge duplicates with lib/hitlProposal.js (decodePipelineField, ...); toSnakeCase
                           already comes from src/shared/text.ts
components/graph/GraphView.js   wraps NeoVis; replaces the four repeated NeoVisGraphPreview blocks in App
pages/
  WorkspaceLayout.js       graph | divider | side panel shell shared by all routes
  MainPage.js  HitlPage.js  SchemaPage.js  JobsPage.js  AdminPage.js
```

**Steps** (one commit each; verify after each):

1. `config/constants.js` and `lib/pipelineDraft.js` (pure moves; merge duplicate helpers with `lib/hitlProposal.js`).
2. `GraphView.js`, replacing the four repeated graph blocks.
3. Hooks, one per commit, `useGraph` first because almost everything depends on it. This is the only risky step: state shared inside `App` must be passed explicitly.
4. `WorkspaceLayout` and the pages; `App` becomes a route switch.
5. Replace the client-side parser `lib/hitlProposal.js` with the server's parsed `records` (review finding F).

**Verification** (same method as the component split):

- ESLint `no-undef` / `no-unused-vars` with the React JSX rules (esbuild does not report missing imports).
- Render all routes headlessly (jsdom) with the old and new bundles and compare the HTML.
- Manual click-through: select and edit nodes on `/`, edit/approve/regenerate on `/hitl`, schema save, jobs, admin, divider resize.

**Open questions.**

- Per-component CSS files (LWC-style folders) or keep one `styles.css`? esbuild can bundle CSS imports.
- Keep the Jobs page? Its jobs need the server LLM, which is unavailable in the owner's main environment (see MM-025 Maintenance jobs revamp).

---

## MM-004 App data store (SQLite), starting with proposals: **First version done** (branch `feature/app-data-store`, merged into `master` 2026-12-25; steps and checks in `activeContext.md`)

**Goal.** One store for the data the app itself needs, separate from the knowledge: proposals first, later users, spaces and everything else the app keeps (owner, 2026-12-23). Today proposals live as Chroma documents parsed by section markers, with flat metadata. That is awkward for batches, provenance, history, and agent feedback, and proposals cannot be rebuilt if the collection is lost. Also the LLM's pipe text is the storage format: every read parses it again, and any change to the record syntax becomes a data migration (review finding B).

**Three stores (owner, 2026-12-23).** `GraphStore`: the knowledge graph, source of truth for knowledge. `AppDataStore`: source of truth for app data. `VectorStore`: derived embeddings only (nodes, relations, and pending proposals for the pending-context retrieval), so everything in it can be rebuilt from the other two; optional with MM-009 SQLite lite store; for the graph database's own vector index see Future Vision. This replaces the `ProposalStore` half of today's `VectorStore` (`SearchStore & ProposalStore`, both Chroma) and ends core.md's exception that proposals live only in Chroma and cannot be rebuilt (update core.md with it).

**Direction.** An `AppDataStore` contract with one small interface per area, so the contract grows area by area instead of becoming one large interface: `appData.proposals` now; later `users` (Users and roles), `spaces`, per-space schema and prompts (Spaces), and possibly the admin audit log (a JSONL file today) and admin sessions (in memory today, so a restart logs out). One SQLite file through Node's built-in `node:sqlite` (no npm package, no server; no warning on Node 24, an experimental warning on Node 22, see README Setup). Only the SQLite implementation is built (owner, 2026-12-23); the contract stays an interface so another database can be added later. Structured records are the next step (the first version keeps the pipe text): render pipe text only for prompts and display. Versioned migrations from the first version (`PRAGMA user_version` plus numbered migration steps), because users and spaces will add tables and MindMesh has no migration system yet. Backups already carry proposals (backup v2); the restore path writes to the new store. No space id for now (see Spaces).

**Tests.** Done with the first version, except the provenance links, which come with provenance. A test file that calls the store directly (migrations from an empty and from an older database, list order and paging, filters, provenance links, delete) on a SQLite `:memory:` database, so it runs in `npm test` with no service and runs the real SQL. The existing web API and MCP tests switch their proposals from the fake Chroma client to SQLite `:memory:` in `createTestServices()`, so they cover the new store too. Written with the store, as part of its done-when; the harness of Store contract tests and test revamp can be reused for it.

**First version (2026-12-24).** Done: the contract, the SQLite store with migrations, `ProposalStorage` as the one gate (SQLite first, then the Chroma proposal index), backup and restore, the index rebuilt by `kg:reindex-vectors` and the admin reindex, `data/appdata` (Chroma stays in `./chroma`, started with plain `chroma run`), docs. Owner decisions for it (2026-12-23): the body stays the pipe text (structured records are the next step of this item, with the HITL editor); no migration of existing Chroma proposals (the owner had none worth keeping; old entries are skipped); approved and rejected proposals are still deleted (provenance below decides whether to keep them). Still open: structured records (review finding B), and the list below.

**What a real store enables (decide which to build with it).**

- **Provenance** (agreed direction, owner 2026-12-11 and 2026-12-24): approving a proposal keeps it in the app data store (status `approved`, with the reviewer and time; rejected ones possibly kept with the reason) instead of deleting it, and every node and relation it created or changed records that proposal's id, so the app data store holds where each fact came from and "which ingestion produced this node" can be answered. Needs: a link table in the app data store (proposal id <-> node / relation id, the operation), the lists and search filtering on `pending`, the proposal index keeping only pending ones, backup and restore carrying approved proposals, and a decision on what a graph delete does to the links. The first version still deletes approved and rejected proposals (owner, 2026-12-23).
  - **Claim before deciding** (owner, 2026-12-25; fixes the known issue "Approving and rejecting the same proposal at the same time"). Approve and reject first move the proposal out of `pending` with one conditional update (`UPDATE ... SET status = 'approving' WHERE id = ? AND status = 'pending'`; SQLite has no row locks, so the condition in the same statement is the lock). Only the request whose update changed a row goes on; the other gets 409 `PROPOSAL_NOT_PENDING`. Approve then writes the graph and sets `approved`; when the graph write fails it sets the proposal back to `pending`, so the reviewer can fix and retry. A proposal left in `approving` by a crash is shown to reviewers as stuck, with a way to retry or release it. A claim by delete (`DELETE ... WHERE status = 'pending'`) was considered for the first version and not used: a failed or crashed graph write would then lose the proposal.
  - **Changelog view** (owner, 2026-12-25): a screen listing the changes to the graph with their diffs, built on the kept proposals. Needs the values before each change stored at approve time, and direct reviewer edits and maintenance recorded too. Also the first step of MM-023 Fact versioning.
- Regeneration history (original + latest variant was discussed) and the reject reason kept (MCP `reject_proposal` logs it to stderr only).
- **Batches**: a source document and topic label per submission, grouped in review.
- **Seeding modes** on MCP `submit_ingest`: `nodes` / `relations` / `full`, rejecting records that do not match. A skill can ask for nodes only, but the tool must enforce it. Supports nodes-first seeding: first what exists, later how it connects.
- **Send back with comment**: reviewer notes exist; an agent-side listing of sent-back proposals (`get_feedback`) lets a rework skill pick them up.
- Proposer on every proposal (already stored as the author) and, with Users and roles, the role.

---

## MM-005 Store contract tests and test revamp: **Planned**

**Why.** `npm test` (269 tests on 2026-12-24) runs the whole app on an in-memory graph store, and nothing checks that it behaves like Neo4j; if the two drift apart, the tests pass while the real app is wrong. The Neo4j store itself (`neo4jGraphStore.ts`, `neo4jRecords.ts`, about 1,070 lines) is never loaded by `npm test`; only the live checks (`kg:test-db`, `node test/mcpSmokeTest.ts`) touch it. Coverage on 2026-12-22 (`npm run test:coverage`): 87.8% of lines in the files the tests load, about 75% of the backend.

**Direction.** Contract tests: one set of tests written once against a store contract and run against every implementation of it (`graphStoreContract(name, createStore)`), calling store methods directly: deleting a node deletes its relations, a scope filter matches a node that does not state the dimension, exact matches first in `searchNodes`, a payload apply replaces only the stated scope dimensions, ids stay unique, and so on (roughly 30-50 tests). Runs in `npm test` against the in-memory store (proving the fake the other tests rely on), and as an opt-in command (`npm run test:neo4j`) against a throwaway Neo4j, for example a Docker container, never the owner's data; skipped when no Neo4j is running. Later stores (the SQLite graph store of SQLite lite store) run the same tests. Not a copy of the existing tests: those test MindMesh's logic and stay on the in-memory store. Mocking the Neo4j driver was considered and rejected: a fake session accepts any Cypher, so it would not catch a broken query.

**Also.** Unit tests for `neo4jRecords.ts` (pure functions, driver value types, no connection); optional CI (GitHub Actions running `npm test` and `npm run typecheck`; the repo has none).

**Features that work but have no tests** (coverage 2026-12-24, `npm run test:coverage`: 88% of lines in the files the tests load). Each can be tested with the existing helpers unless noted:

- MCP resources (`src/apps/mcp/resources.ts`, 59% of lines, 14% of functions): reading `mindmesh://schema`, `mindmesh://graph`, `mindmesh://hitl/notes`, `mindmesh://nodes/{nodeId}`, `mindmesh://relations/{relationId}` (the live smoke test reads only the schema).
- Graph read routes (`src/apps/api/graphRoutes.ts`, 73%): `GET /api/graph`, `/api/nodes/search`, `/api/nodes/:id/neighborhood`, `/api/nodes/:id/relations`.
- HITL preview (`src/core/proposals/proposalPreview.ts`, 79%): the overlay when a proposal's relation points at a node that exists only in that proposal (`ensurePendingEndpointNode()`).
- LLM and embedding providers (31-61%): hub embeddings, the custom HTTP relay, parts of hub chat and Ollama; needs a fake HTTP server (a local `node:http` listener in the test).
- Not loaded by `npm test` at all: the Neo4j store (the contract tests above) and the CLIs (thin wrappers; a test per CLI only if one grows logic).

**Open.** Whether Docker is available on the owner's machine.

---

## MM-033 Browser-driven UI testing: **Idea** (owner, 2026-12-26)

**Why.** The web UI is tested only through its API and a few jsdom renders. jsdom builds the page without a real browser, so it cannot show layout, the NeoVis graph canvas, the camera moving to a clicked HITL card, or a dialog that opens off screen. A coding agent can test the backend and MCP today (scripts, `npm test`, an MCP client over stdio) but cannot see the UI, so every UI change still needs a person to click through it.

**Direction.**

- Scripted browser tests with Playwright rather than Selenium: it is Node-native, needs one npm dev dependency, runs Chromium, Firefox and WebKit headless, waits for elements by itself, and records screenshots and traces of a failed run. The tests (for example `test/e2e/*.spec.ts`, `npm run test:e2e`) start a test server on port 3100 over the in-memory stores, as `npm test` does, so they need no Neo4j, Chroma or LLM. First flows: ingest -> edit a record on `/hitl` -> approve; reviewer notes and regenerate (fake LLM); a schema edit and the stale-save refusal; admin login; clicking a HITL card moves the graph camera.
- AI-driven testing: the coding agent drives a real browser (a Playwright MCP server, or a browser extension the agent can control), reads the page and its screenshots, and reports what looks wrong or confusing, as a person would in the usage test. Each real finding becomes a scripted test or roadmap input.
- Opt-in, outside `npm test`, because Playwright downloads its browsers (a few hundred MB). A dev dependency only: running MindMesh never needs it (MM-027 Locked-down machine readiness).

**Open.** Which flows first; whether to compare screenshots between runs (catches visual changes, but they break on every intended restyle); how to check the graph canvas (NeoVis state through the page, or screenshots only); whether it waits for MM-014 UI revamp, or comes first to protect MM-003 Split `App()` into hooks and pages and the revamp from regressions.

---

## MM-006 Concurrency review: **Planned** (owner, 2026-12-25)

**Why.** The app data store design review (2026-12-25) found races where two requests touch the same data: a late reviewer-notes save or regeneration could bring back a decided proposal (fixed: `update()` writes only while pending), and approve plus reject at the same time can both succeed (known issue, fixed by the claim design under Provenance above). The web server and the MCP server are separate processes, and two tabs, two reviewers or a reviewer and an agent can act at once, so the same patterns exist elsewhere. A quick check found:

| # | Where | Pattern | What can happen | Likelihood |
|---|---|---|---|---|
| A | Direct node or relation edit in the UI | Read, then write later with no check | A reviewer's form holds an old description; saving it overwrites a newer approved change without notice (the same pattern as the proposal fix) | Medium, once several people review |
| B | Two writes to the same node close together (approve, auto ingest, direct edit) | Neo4j, then the vector, per request | A writes Neo4j, B writes Neo4j, B writes its vector, A writes its vector: Neo4j holds B's text, the vector A's. The consistency check compares ids only, so it does not see it | Low; Reindex fixes it |
| C | Admin restore, wipe or reindex while others work | No maintenance mode | An approve lands in the middle of a restore's wipe and rewrite; a write during a fresh reindex can be overwritten by the reindex's older read | Low, but silent |
| D | Schema file: approve merging type suggestions while the schema editor saves, in the other process | Read, merge, write | The editor checks a hash (`SCHEMA_CHANGED`, 409); the merge does not. Safe inside one process (no `await` between read and write), but across the web and MCP processes one change can overwrite the other | Very low (milliseconds) |
| E | Two ingests of overlapping text at once | Neither sees the other's pending proposal | Two proposals create the same node; the second approve becomes an update. Duplicates for the reviewer, nothing broken | Accepted (see the related known issue) |

**Direction.**

- Method, kept in `docs/` as the review's result: an access matrix (operations as rows; shared resources as columns: Neo4j node or relation, its vector, the proposal row, the proposal index entry, the schema file; R/W in the cells). Every pair of operations that writes the same column, or reads it and then writes it, is checked. A state diagram per entity with a status (proposal now; users and spaces later): every transition is a conditional write (`WHERE status = <from>`, core.md). A sequence diagram with parallel lifelines for each pair that needs explaining.
- A: optimistic check on direct edits: the form sends the version it loaded (`updatedAt`), the graph write happens only if it is unchanged, else 409 (like `SCHEMA_CHANGED` and `PROPOSAL_NOT_PENDING`).
- B: the vector write checks the text against what Neo4j holds now, or a content check in the admin consistency check, or accept it with Reindex as the fix.
- C: a maintenance flag during restore, wipe and reindex that makes other writes fail with a clear message. It must be seen by both processes (a row in the app data store, not a variable in memory).
- D: the merge checks the file hash like the editor, or the schema moves into the app data store.
- Each finding is fixed, or recorded in `docs/knownIssues.md` with the owner's decision.

**Open.** Which of A to D to fix before Users and roles; whether the matrix also covers the planned areas (users, spaces).

---

## MM-007 Logging revamp: **Planned** (owner, 2026-12-25)

**Why.** The owner does not like the current design. There are two mechanisms: `console.log` progress lines (`logStep()`; stderr only in the MCP process, through `routeConsoleToStderr()`), and a `DebugLogger` object that writes one trace file per request (`ingest-*.log`, `ask-*.log`, `ingest-regenerate-*.log`), created at the entry point and passed by hand through the services (115 references in 9 files on 2026-12-25). It is passed because each request has its own file: one shared logger instance could not tell which of two concurrent requests a line belongs to.

**Direction.** One global `log` module that any code imports, with no logger parameters, and `AsyncLocalStorage` (Node's built-in `node:async_hooks`) for the request context: the route or MCP tool starts a context once (request id, scope, the trace file when `logging` enables that scope), and `log.debug()` / `log.info()` / `log.warn()` / `log.error()` anywhere below find the current request's trace through every `await`. Levels; output always to stderr (so the MCP stdout rule holds by design); structured lines with the request id; the per-request trace file kept for debugging prompts and LLM answers. The `console.log` progress lines and the `debugLogger` parameters go away. No logging package unless the module grows past what a small file does well.

**Tests.** A test that two overlapping requests write to their own traces; a test that nothing reaches stdout (as for the MCP console today).

**Open.** Whether the admin audit log (a JSONL file) moves onto the same module or stays separate; log rotation and retention.

---

## MM-026 Evaluation set for search and extraction: **Planned** (owner, 2026-12-26)

**Goal.** Measure whether a change makes retrieval or extraction better or worse, instead of judging by a few manual tries. Needed for the fusion weights of MM-008 Full-text search, the `Also called:` prompt change, MM-024 Ranking the expanded neighbourhood, and any later prompt change.

**Direction proposed.**

- Retrieval cases: a question and the nodes it should find as entry points (and, for Ask, the facts the answer must contain). The report gives, per case and in total, how many expected nodes were found in the top N.
- Extraction cases: a sample text and the records it should produce (node names and types, relations). The report gives what was found, missed and extra.
- One command (for example `npm run kg:eval`), run against the configured stores and LLM on a throwaway graph built from fixture data, never the owner's graph. Results saved with the date and the config used, so two runs can be compared. Not part of `npm test` (it needs the LLM and costs calls).
- Cases use the made-up field-service project in tracked files; real cases from the owner's work stay local and gitignored (core.md: tracked files never identify the owner's project). MM-010 Validate on a real story can supply the first real ones.

**Open.** How many cases are enough to trust a difference; whether extraction cases compare exact names or allow near matches; how the LLM judges answer facts, if at all.

---

## MM-027 Locked-down machine readiness: **Planned** (owner, 2026-12-26)

**Goal.** MindMesh starts safely and is easy to diagnose on a locked-down machine where it is installed and run but not developed, before a real environment exposes surprises.

**Direction proposed.**

- `kg:doctor`: one command that checks everything and prints one report with a clear fix per problem: Node version, `config.json` and replacements parse, each configured store (Neo4j database, Chroma, app data store file and whether `data/` is writable), the LLM and the embedding provider, the schema and prompt files. Builds on `kg:test-db` and `kg:test-llm` (which it may replace). Read-only; it writes nothing to the graph or the stores.
- The web server listens on this machine only by default (`127.0.0.1`); listening on the network is an explicit config setting. Today it listens on all interfaces and the write API has no login, which a security scan may flag. This brings forward the listen-address stopgap that MM-016 Users and roles and MM-017 Config revamp mention (owner, 2026-12-26; earlier the owner had chosen user management over a bind-address fix). Where the setting lives in `config.json` is decided here, so MM-017 Config revamp keeps it.
- Check what the machine allows before relying on it: `node --version`, `npm ci` (blocked registries or packages with compiled code), Neo4j and Chroma availability, LLM and embedding endpoints through the machine's network (proxies, firewalls).

**Open.** Whether `kg:doctor` also tries a tiny write and delete with throwaway ids (more certain, but no longer read-only).

---

## MM-008 Full-text (BM25) search in hybrid retrieval: **Done** (branch `feature/MM-008-bm25`, merged into `master` 2026-12-28)

**Goal.** Retrieval was vector-only (Chroma entry nodes; MCP `search_nodes` text mode is a `CONTAINS` scan). Embeddings match exact identifiers badly: Apex class and component API names (`AccountHelper`), field names, error codes. Since node name prefixes, ingest must find an existing `apex_…` node to reuse its name, so missing it creates a duplicate. Marked very important in `TODO.md`.

**Design (owner, 2026-12-27).** Each store has one fixed search job. No setting chooses between stores.

| Store | Search job |
|---|---|
| `GraphStore` | BM25 on nodes and relations |
| `AppDataStore` | BM25 on proposals |
| `VectorStore` | Vector search on nodes, relations and proposals |
| MindMesh core | Merges the result lists (reciprocal rank fusion, RRF) |

- BM25 sits with the store that owns the text, so its index changes in the same transaction as the data: no sync step, no reindex, no repair. The vector store holds only rebuildable copies.
- BM25 is a required part of the `GraphStore` and `AppDataStore` contracts, not an optional capability: every future adapter provides it. Either search can be switched off for a machine that lacks what it needs, never both (owner, 2026-12-28): `search.vector: false` runs without Chroma and an embedding model, `search.bm25: false` without FTS5. A search that is on and fails stays an error.
- RRF is always done in core, never in a database. It needs only each hit's position and the shared id (`node:<name>`, `rel:<hash>`, the proposal id), so it merges lists from different systems, and their scores (cosine distance, Lucene score, FTS5 `bm25()`) never have to be comparable.
- Considered and not chosen: a config setting for which store does which search (Future Vision, "Choosing the store per kind of search"), and one SQLite full-text index for everything, also beside Neo4j (a second copy to keep in sync).

Behavior is in README (Search, Configuration); code locations in codeMap (Search).

**Numbers** (owner, 2026-12-27: every number that may need tuning goes into `config.json`). A change needs a restart, never a reindex. A missing new key takes the start value, so an existing `config.json` keeps working.

| Key | Value | Meaning |
|---|---|---|
| `rag.topK` (exists) | 5 | Nodes kept for Ask |
| `rag.proposalTopK` | 5 | Proposals kept for Ask (was `rag.topK`) |
| `ingestion.contextTopK` (existed, was 5) | 25 (first agreed: 15) | Nodes kept for ingest; it now counts nodes only |
| `ingestion.contextProposalTopK` | 5 | Proposals kept for ingest by search (was `contextTopK`) |
| `ingestion.contextRecentProposals` | 10 | Newest pending proposals ingest adds whatever their topic, so a fact submitted a moment ago is not proposed again (was `max(contextTopK * 5, 20)`, so 25; the owner chose 10 to keep the prompt short). Older ones are still found by the proposal search |
| `search.candidates` | 20 | Hits taken from each search before merging; the caller's limit when that is higher |
| `search.bm25Share` | 0.5 (replaced `textWeight` and `vectorWeight`) | Share of the places that goes to nodes only BM25 found; nodes both searches found come first |
| `search.rrfK` | 60 | RRF constant: a hit scores `1 / (rrfK + rank)`; lower favours the top ranks |
| `search.nameWeight` | 1.5 (first agreed: 3) | Inside BM25 on nodes and relations: a name or label match against a description match |

Not in the config: 400 words per Neo4j query (a technical limit; the scores of several queries are added up, so it changes no result) and BM25's own `k1` and `b` (built into Neo4j and FTS5).

**Why these numbers** (measured 2026-12-27 on made-up data, 418 nodes, real embedding model and a real Neo4j 5.26; share of the right nodes found). To confirm on real text with MM-026 Evaluation set for search and extraction.

| Search | Exact names, codes (top 5) | Ingest of a 900-word text naming 8 nodes | Question in other words (top 5) |
|---|---|---|---|
| Vectors only (before) | 92% | 5% (15 kept) | 40% |
| Merged 1 : 1, names x 3 | 100% | 80% (15 kept) | 20% |
| Merged 1.25 : 1, names x 1.5 (dropped) | 100% | 92% (15 kept) | 20% |
| Merged 1 : 1, names x 1.5 (now) | not measured | 92% (25 kept) | not measured |

**Why a share and not weights** (owner, 2026-12-28). RRF weights do not say how the places are shared out: with rrfK 60 and different nodes in the two lists, 1.25 : 1 gave BM25 14 of 15 places and 4 of 5, and 1.08 : 1 gave 10 of 15 but also 4 of 5. The measurement did not show it, because its texts always name the nodes they are about. `bm25Share` gives the same split for any number of places; 0.5 is a neutral start, since no real data favours either search. At 0.5 it keeps the same nodes as weights 1 : 1 (checked on 16,000 random lists: identical for 5 places, less than 1 of 25 different on average).

With names x 3, a word that many names share ("Helper") pushes those nodes above the ones the text describes. The last column is the price of merging: words now take some of the 5 places, whatever the weights (only 10 questions, with many nodes made to share their words). A higher `rag.topK` gives the places back.

The first hit of each search is always kept; RRF fills the other places. Plain RRF would drop it: a node that is 20th in both lists scores 0.025, a node that is 1st in one list only 0.016, and an exact name that only BM25 finds is the reason for this item.

**Checked (2026-12-27).**

- Self-hosted Chroma cannot do BM25: server 1.5.9 (the latest stable release, May 2026) answers "Sparse vector indexing is not enabled in local". Chroma [joined Replit](https://trychroma.com/blog/chroma-joins-replit) in October 2026 and announced the [end of Chroma Cloud](https://trychroma.com/cloud-wind-down) for 2026-12-22; the open-source version continues.
- SQLite FTS5 works in `node:sqlite` (Node 24.18.1), rolls back with the transaction, and splits `apex_account_helper` into its words. User text passed to it unquoted is a syntax error (`PRM-4012`, `what's`), so each adapter quotes the words it searches.
- Neo4j, first with the Lucene libraries it ships (9.11 and 10.4), then on a throwaway 5.26 Community server and on the owner's 2026.04 Enterprise server: the scoring is BM25; the default analyzer keeps `apex_account_helper` as one word, so "account helper" misses it unless the split words are indexed too; a query with more than 1,024 clauses (words x fields) fails, so a long text becomes several queries of 400 words over two fields, whose scores are added up in one Cypher call (checked: same ranking as one query; 10,000 words over 3,000 nodes in 0.4 seconds). Full-text indexes cover several properties, nodes and relationships, and change with the transaction by default ([docs](https://neo4j.com/docs/cypher-manual/current/indexes/semantic-indexes/full-text-indexes/)). As of 2026.10 the query procedures are deprecated in favour of the `SEARCH` clause, which 5.x does not have; the adapter uses the procedures.

**Built** (2026-12-27; `npm test` 319 pass, typecheck clean).

1. One Ask path: `answer()` calls `retrieveContext()`.
2. `searchWords()` / `searchTokens()` (`src/shared`, because the adapters need them too) and `mergeRankings()`.
3. Neo4j BM25: `textSearchNodes()` / `textSearchRelations()`, two full-text indexes over two derived properties (names, text).
4. `GraphSearch`, used by Ask, ingest and `GraphReadService`; the new config numbers.
5. Proposals: an FTS5 table of split words, derived and refreshed at start (no schema step, so `master` can still open the file), and the merge in `ProposalStorage.search()`.
6. MCP: `search_nodes` `hybrid` by default, `search_relations` always there (no `relationSearch` capability), `matchedBy` in results.
7. The `Also called:` rule in the extraction prompt (tried on the configured LLM with five made-up texts).
8. Docs, and an end-to-end check on throwaway Neo4j 5.26 and Chroma servers through the real MCP server: exact names, split names, codes and `Also called:` names rank first; three nodes named only in the last sentence of a 1,100-word text are all found (none before).

9. The Neo4j search checked on the owner's server (2026.04 Enterprise) with `zztest_*` records: all pass, records removed, counts unchanged (the graph was empty); the two full-text indexes stay.

10. Fixes from the code and design review (2026-12-28; `npm test` 336 pass): Ask searches without labels, proposals are split like nodes, no single-letter parts, `bm25Share`, 25 nodes for ingest, the switches. Checked live with `node test/mcpSmokeTest.ts` (which now also searches) in a throwaway copy with its own Chroma and app data file on the owner's Neo4j: both searches, words only, meaning only; and the admin panel without Chroma. Decided against: refreshing the word properties of the graph on Reindex (nobody edits the database directly), and searching with a read-only Neo4j login (`docs/knownIssues.md`).
11. `node test/mcpSmokeTest.ts` on the owner's own stores (2026-12-28): all pass, every count unchanged.

**Chat history.** The web UI's chat history stays part of the search text until MM-034 Agentic Ask on the server is built (owner, 2026-12-27; `docs/knownIssues.md`), so BM25 also matches words of old answers in a follow-up question. MCP is not affected.

**Long texts in the search by meaning.** Not solved here (owner, 2026-12-27): the embedding model still reads only the start of a long text. See MM-035 Long texts beyond the embedding token limit.

**Other names through descriptions** (owner, 2026-12-26, instead of MM-020 Node aliases). The extraction prompt asks the model to put the other names the source uses for a node into its description, in one fixed form at the end (for example `Also called: intake form, job request screen.`). The full-text index on `description` then finds them, and the record syntax stays unchanged; embeddings include the description, so vector search benefits too. Watch: an update replaces the whole description (and within one extraction the newer description wins), so the prompt must tell the model to keep the existing `Also called:` names when it rewrites a description. The fixed form also keeps them easy to move into a field if MM-020 Node aliases is ever built. Prompt files and README change together.

**Open questions.** Whether the numbers hold on real text (MM-026 Evaluation set for search and extraction, or the first weeks of use); word endings ("duplicates" does not find "duplicate" by BM25; vectors cover it today, MM-009 SQLite lite store without vectors will not have them); whether the admin query console gets a full-text tab.

---

## MM-020 Node aliases: **Deferred** (owner, 2026-12-26)

**Goal.** The other names a node is known by (an abbreviation, an old name, another team's word for it), so a search by any of them finds the node, and extraction reuses the existing node instead of creating a duplicate. Makes MM-008 Full-text search much more useful when embeddings are not available.

**Direction (owner, 2026-12-26).** An `aliases` field on nodes in the graph, filled by MindMesh from the descriptions, never a column in the record syntax: the model only writes other names into the description in the fixed `Also called:` form (MM-008 Full-text search), so the prompt and the record syntax stay as they are.

- Parsed in MindMesh, not by a database trigger (APOC triggers need a plugin and server config, would hold logic outside `GraphWriteService`, would not run on the in-memory test store or MM-009 SQLite lite store, and would act after review).
- Parsed twice. When the proposal is prepared: the names show on the HITL card, and a name equal to another node's name or alias is a review signal. When the graph is written: the new names are added to the stored ones, and model writes never remove any, so a rewritten description cannot drop older names.
- Only people shrink the list: a direct reviewer edit can remove a wrong or invented name. A merge (MM-022 Node merge and split) adds the merged node's name.
- The field gets its own full-text index entry (it can be weighted above the description, so a name is not drowned in a long text) and is part of the embedded text; it allows an exact lookup by alias. Never used as an id: the id stays `node:<name>`.
- Parsing rules: a fixed label and comma-separated names; a few label variants accepted ("Also known as"); a line that cannot be read is skipped, never guessed.

**Deferred (owner, 2026-12-26).** Not now: the field adds maintenance. A column in the record syntax was rejected outright: it lengthens the syntax, and every extra rule and column gives the model more room to produce wrong output. Until the field is built, other names live only in the description (MM-008 Full-text search, "Other names through descriptions"). Candidate timing: right after MM-008 Full-text search, since the prompt work for `Also called:` happens there and the field is only MindMesh code.

**Open.** Whether relations get aliases; whether names with a comma need escaping; whether the `Also called:` line stays in the description once copied (simpler, and the model sees the names when it rewrites) or is removed (cleaner, but then the model needs the field in its context).

---

## MM-021 Relation endpoint rules: **Idea** (owner, 2026-12-25)

**Goal.** The schema says which node types each relation type may connect, and optionally how many relations of a type a node may have. Today the only check is that both endpoints exist (the `relationEndpoint` violation); their types are not checked.

**Owner's idea.** Each relation type lists its allowed source and target node types, with a mode: loose (informative) or strict (checked when the graph is written). Ingest may suggest changes to these lists (overwrite or append). A limit such as "a node of type A has at most one relation of this type".

**Direction proposed (agree when the item starts).**

- Mode per relation type. `loose`: a mismatch is a review signal (the proposal always reaches review, like `AMBIGUITY:`). `strict`: a mismatch is a schema violation. A relation type with no lists is not checked, so existing schemas keep working.
- No endpoint-type fields in the relation record: the types are already known from the node records in the payload or from the graph, and repeating them lets the model contradict itself.
- The model may only suggest adding an allowed pair: a type suggestion in the proposal, merged into the schema on approval like new types today. Overwriting or removing allowed types is human-only, in the schema editor. Tightening a rule reports the existing relations that break it, as nodes with a removed type are reported.
- A typed graph, not yet a type hierarchy. A hierarchy is a separate, later addition: a `parent` on node types, so a rule that allows a parent type accepts its subtypes.
- Limits are checked inside the graph write's transaction, so two proposals that each add one relation cannot both pass (see MM-006 Concurrency review).

**Learn from first.** Graphiti's `edge_type_map` (allowed relation types per pair of entity types) and SelfGraph's `max_count` limits and contradiction modes (Background: similar tools).

**Open.** Limits per source only, or per target too; what approve does when a limit is reached (a violation, or an offer to replace the existing relation); showing these violations in the HITL preview (it does not show `relationEndpoint` today, see `docs/knownIssues.md`).

---

## MM-009 SQLite lite store: **In progress** (step 1, the build, done 2026-12-29)

**Goal.** Run MindMesh with no database server, no npm database driver and no embedding model: the individual scale and locked-down machines (owner, 2026-12-11).

**Owner's note (2026-12-23).** What was meant: a small home-made graph database, nodes and relations in plain SQLite tables with no Cypher, implementing `GraphStore`, for an environment with neither a graph database nor a vector database. The design is still open and will be worked out when this item starts.

**Owner's notes (2026-12-25).** Designed with Spaces in mind: a `space` column in every table, or one file per space (decide when the item starts). A ready-made embedded graph database from npm would also do, but none is known to be well maintained (Kùzu, the best candidate, was archived in 2025 as far as known; check again when the item starts), and most ship compiled code that locked-down machines may block. That is why the direction uses the built-in `node:sqlite`.

**Decided (owner, 2026-12-29).** The target is a machine with Node 24 alone: no `npm install`, no Neo4j and no Chroma, so this item and the bundle are both required. The graph gets its own SQLite database file, separate from the app data store (`data/appdata/mindmesh.db`): the graph can then be deleted or replaced without any risk to the proposals, which cannot be rebuilt.

**Direction.** One SQLite database file for the graph through `node:sqlite`: nodes and relations tables (graph store; graph walks and paths through recursive CTEs, checked on v24.18.1), FTS5 for search (BM25, no embeddings). Capabilities: no `cypher` (so no `query_cypher` and no Cypher console in the admin panel; a read-only SQL tool may come later); `paths` is supported. The vector store is switched off (`search.vector: false`). Chosen over JSON files with an in-memory cache: SQLite gives atomic writes and indexes without writing cache-sync and crash-safety code.

**Deployment (built 2026-12-29).** `npm run build:dist` writes `dist/`: both servers and the UI without `node_modules`. It is committed and pushed, and the other machine only pulls and runs it (owner, 2026-12-29). README: Run without npm install.

**Without embeddings, and with them (owner, 2026-12-26).** With no embedding model, the vector store is switched off (`search.vector: false`, built with MM-008 Full-text search) and search is FTS5 alone, as designed in MM-008 Full-text search; over MCP the agent supplies the meaning (it rephrases and searches again), and the `Also called:` names in descriptions help (MM-020 Node aliases). If an approved embedding endpoint is reachable, vectors can live in a SQLite table and be compared in plain JavaScript (fast enough for a few thousand nodes; no SQLite extension, since compiled extensions may be blocked). That is a `SearchStore` of its own, never the app data store (core.md).

**Tests for moving between stores (owner, 2026-12-26).** Backup and restore already go through the store contract (`getGraphSnapshot`, `restoreGraph`), so a backup from one store should restore into another. Test it: in `npm test`, back up from the in-memory store and restore into the SQLite store (and the reverse), comparing nodes, relations and every property, timestamps included; as a live check, a backup from the owner's Neo4j restored into a SQLite store. Cover a restore with no embeddings (the full-text index takes the index calls; the proposal index is optional) and the 10,000-node backup limit (`BACKUP_NODE_LIMIT`, the file says when it was truncated). This is also how an existing graph moves to a machine without Neo4j.

**Steps.** (1) Done: the build. `dist/` is first committed when the SQLite graph works, because a build before that is outdated at once. (2) Implement `GraphStore` on SQLite against the contract, BM25 searches included, run the store contract tests (Store contract tests and test revamp) and the existing test suite against it, the bundle script, a README section per deployment scale. Admin backup and restore work unchanged (they go through the contracts).

---

## MM-030 Node mentions in agent chat: **Planned** (owner, 2026-12-26)

**Goal.** Pull a node into a coding agent's chat by typing `@` and its name, so the agent gets that node's knowledge without a search step. Useful most where search is weakest (no embeddings).

**Today.** Each node is already an MCP resource (`mindmesh://nodes/{nodeId}`), but the resource template has no list (`list: undefined` in `src/apps/mcp/resources.ts`), so an agent cannot offer nodes to pick.

**Direction proposed.** Make nodes findable as resources: completion on the template's `nodeId` (search by name, label and the `Also called:` names through MM-008 Full-text search, as the user types), and a short list (for example recently changed nodes) for agents that only show listed resources. The resource content stays as today (the node, its relations, its scope). Read-only.

**Open.** Which of the agents in use offer `@` for MCP resources, and whether they use completion or only the list; whether relations get the same.

---

## MM-010 Validate on one real groomed story: **Idea**

**Goal.** Prove the knowledge graph catches indirect dependencies the owner would miss, before investing in the larger product items.

**Plan from the v2 discussion.**

1. Pull Salesforce metadata for only the area one story touches (components, classes, flows, fields, page assignments) and build that technical slice deterministically with a small parser. Node names follow the schema's name prefixes (`withNamePrefix()`: `apex_account_helper`, label = the exact API name), and the parser's output goes through the normal proposal path (or `auto` mode), never straight to the store.
2. Add the functional knowledge for that area through ingest + HITL (MCP agent, nodes first).
3. Run the agent's impact analysis with and without the knowledge graph and compare what each catches. If the graph catches at least one missed indirect dependency, continue with the product items; if not, rethink before building more.

Needs no code change: the current MCP tools cover dependency walks (`explore_graph` with `direction`, `find_paths`). Can run during any phase.

---

## MM-011 Lower HITL friction: **Idea**

From `TODO.md` ("diffuse HITL", AI-assisted review) and the v2 diagnosis (HITL friction was the first reason v1 went unused). Pieces, each buildable alone:

- **Tiered HITL (severity levels).** The first tier is done: `auto` mode applies only clean creates and updates; any ambiguity, contradiction, or delete goes to review. Next: the LLM emits a severity per signal (for example `AMBIGUITY:HIGH:<reason>`, levels HIGH / MEDIUM / LOW); HIGH and MEDIUM need HITL, LOW can auto-apply. Needs a prompt change, a parser for the level, and a rule change in `reviewReasons()`.
- **Inline review where you ingest.** After an ingest, the chat panel shows the proposal as a compact diff (creates / updates / deletes / flags) with approve or reject per row, inline edit and "approve all clean"; the HITL page stays as the inbox for agent and contributor submissions and deferred items.
- **Duplicate handling.** A possible-duplicate badge on a proposed node (closest existing nodes by name and meaning) and a **merge into existing node** action that rewrites the proposal's references to the existing name. Duplicates already in the graph: MM-022 Node merge and split.
- **AI-assisted review.** Regenerate with notes exists (UI and MCP). Further: successive prompts that add facts to, or modify, an open proposal instead of re-extracting it.
- **Similarity hints.** Vector similarity may propose a relation as a HITL proposal, never create one.

---

## MM-022 Node merge and split: **Idea** (owner, 2026-12-25)

**Goal.** Fix one entity stored as several nodes (merge), and the opposite, two entities stored as one node (split). The duplicate handling in MM-011 Lower HITL friction catches duplicates in proposals before they reach the graph; this fixes the graph itself.

**Direction proposed.**

- Merge B into A: B's relations move to A (their ids are recomputed, because an endpoint changes), the descriptions and scopes are combined for the reviewer to edit, B is deleted, and B's name is kept as another name of A (in A's description, as in MM-008 Full-text search, or in the aliases field if MM-020 Node aliases is ever built). A new record type (for example `NODE_MERGE|<A>|<B>`) that always reaches review, because it deletes a node; vectors follow through `GraphWriteService`.
- Split: a manual screen first (create the new node, pick the relations that move to it). Undoing a merge from history comes later, with provenance (MM-004 App data store) or MM-023 Fact versioning.

**Learn from first.** SelfGraph records every merge and can undo it (`unmerge_entity`), and its merges respect its contradiction mode (Background: similar tools).

**Open.** Whether agents may propose merges over MCP; what happens to relations that become duplicates after a merge (same type and same endpoints).

---

## MM-031 MCP tools for graph jobs: **Done** (owner, 2026-12-26; branch `feature/MM-031-mcp-job-tools`, merged into `master` 2026-12-26; result in `activeContext.md`)

**Goal.** The graph jobs (scanner and nugget) usable over MCP, where the agent does the LLM work. Today they exist only in the web UI and call the server LLM, which the owner's main environment lacks.

**Direction (owner, 2026-12-26).** One read-only tool, `get_job_prompt` (`job`: scanner or nugget; an optional start node by id or exact name, else a random node; `depth`), that returns the job's system prompt and its prompt with the neighbourhood filled in, exactly as the web job sends them to the server LLM. The agent runs it and shows the result to the user; the output is plain text and nothing is stored (accepted for now). `KgJobsService` prepares the prompt once for both paths, so the web job and the MCP tool cannot drift apart. Storing findings and acting on them stays in MM-025 Maintenance jobs revamp.

**Done when.** The tool is listed and described in the server instructions; tests cover a named node, a random node, an unknown node and the prompt matching the web job's; README, codeMap and `docs/architecture.md` updated.

---

## MM-032 Question-guided graph expansion: **Idea** (owner, 2026-12-26)

**Goal.** Context for Ask, ingest and MCP `search_context` that follows the question instead of expanding blindly. Today the expansion is breadth-first from the entry nodes to the configured depth (default 4, at most 2000 nodes), with no regard for the question or the relation types, so one busy node a few hops out can fill the prompt with noise.

**Direction proposed.**

- Guided expansion first, with no extra LLM calls: at each hop, score the neighbours against the question (full-text or vector similarity) and keep only the best few (beam search); rank what is left by importance (MM-024 Ranking the expanded neighbourhood); optionally weight relation types in the schema. Helps Ask, ingest and MCP at once, works on MM-009 SQLite lite store, and works without embeddings once MM-008 Full-text search exists.
- Letting the LLM plan its own searches is MM-034 Agentic Ask on the server.

**Open.** Beam width per hop; whether ingest context (which needs the entities the text names) and Ask (which needs what answers the question) use different settings; how to measure the gain (MM-026 Evaluation set for search and extraction).

---

## MM-034 Agentic Ask on the server: **Planned, later** (owner, 2026-12-27)

**Goal.** The server LLM works in steps instead of one request and one answer: it decides what to look up next and answers when it has enough. First gain: it turns a follow-up into a question that stands on its own, so the search never needs the chat history.

**Why.** Over MCP the agent already works this way. The web UI's Ask does not, and its follow-ups search badly (`docs/knownIssues.md`, "Long chats make the web UI's Ask search badly").

**When (owner, 2026-12-27).** Later: MindMesh is used through MCP for now. It matters once the web UI is used with an LLM API key, for example for personal use.

**Direction proposed, in stages.**

1. **Rewrite the question.** When there is chat history, one LLM call turns history and question into one question with the references filled in ("And which errors can it return?" becomes "Which errors can the permit API return?"). No history, no extra call. The search gets only that question, and `retrieveContext()` loses its `memoryMessages`. If the call fails or returns nothing, the question is searched as typed. The UI shows the rewritten question, so a wrong rewrite is visible. Configuration: one prompt file (`prompts/question-rewrite-system.md`) and its path in the config's `prompts` section, like the other prompts; the LLM and the `rag.memory` settings are the existing ones.
2. **The loop.** At each step the LLM picks one read-only action (search nodes, read a node, explore, find paths) or answers. MindMesh runs the action through the same service functions as the MCP tools and gives the result back. A step limit in the config; at the limit it answers with what it has.
3. **Ingest.** Ingest uses no chat history today, so stage 1 changes nothing there. The same loop could look up each name in the text before extracting, so fewer existing nodes are missed. Writes still go through HITL.

- The LangGraph pattern, not the library: it is a large npm dependency for locked-down machines, and the four LLM providers differ in tool-calling support. The loop is small, and an action can be a line of text the LLM returns, so `LlmProvider.generateText()` is enough.
- Limits: it helps only the web UI and the CLI, needs a server LLM (which the owner's main environment lacks), and makes an answer slower and more expensive with every step.
- For stage 2, if graph queries become an action: parameterized Cypher templates over free-form Cypher. GraphRAG techniques worth reading first: Microsoft GraphRAG (community summaries, local and global search), AGENTiGraph.

**Also fix with stage 1.** The browser keeps only 10 messages (fixed in `src/apps/web/app.js`), so a `rag.memory.maxMessages` above 10 (12 by default) has no effect.

**Done when (stage 1).** The search text of a follow-up holds no chat history, and the entry in `docs/knownIssues.md` is deleted.

**Open.** The step limit; whether the UI shows the steps.

---

## MM-035 Long texts beyond the embedding token limit: **Idea** (owner, 2026-12-27)

**Goal.** The search by meaning uses the whole of a long text. The default embedding model reads at most 512 tokens (about 400 to 500 words) and ignores the rest without an error (`docs/knownIssues.md`, "The default embedding model reads only the start of a long text").

**Why not solved with MM-008 Full-text (BM25) search.** BM25 reads the whole text, so names, codes and other names are found anywhere in it. What is missed: a node that a later part of the text only describes in other words. The owner did not want the simple answer (cut the text into 300-word pieces and search each) and asked for a better one, for two reasons:

- Several vector searches give several lists that have to be merged again.
- Cutting in the middle of a sentence damages its meaning. (BM25 does not have this problem: it compares single words.)

**Options to compare.**

1. **An embedding model with a larger limit** (several read 8,000 tokens). No change in the search code; needs a Reindex, and a model the machine may run or an approved endpoint. One vector for a long text that covers many topics is still vague, so this may help less than it seems.
2. **Pieces at sentence or paragraph borders, with some overlap.** Each piece is one search; a node keeps its best rank over the pieces, so one clear mention is enough and the pieces count as one list in the merge with BM25. Works with every model; costs one embedding per piece.
3. **Search by what the text is about, not by the text.** The agent (MCP) or an LLM call lists the entities first, and each is searched on its own. The instructions of `get_ingest_prompt` already tell the agent to look up what is missing; stage 3 of MM-034 Agentic Ask on the server would do it on the server.

Stored texts have the same limit (long descriptions, proposals with a long input), and only options 1 and 2 help there.

**Decide with.** MM-026 Evaluation set for search and extraction, with some long texts whose nodes are described but not named.

---

## MM-036 Search relations in Ask and ingest: **Idea** (owner, 2026-12-27)

**Goal.** Ask, MCP `search_context` and ingest also find a fact by the text of its relation, not only through the nodes around it.

**Today.** They search nodes only (`GraphSearch.searchNodes()`). Relations reach the context through `expandFromNodes()`: every relation within the configured depth of a found node. Only MCP `search_relations` searches relations directly. So a fact is missed when its telling word stands only in the relation and none of the nodes near it is found. Example: `permit_sync -[uses]-> city_api` with the information "runs nightly", and the question "What runs nightly?".

**Direction proposed.** The search exists already: `GraphSearch.searchRelations()` (by words and by meaning, merged). Run it beside the node search and add both endpoints of each found relation to the entry nodes; the expansion then brings the relation itself. How many relations to keep is a config number each for Ask and for ingest, separate from the node numbers, so relations never take the places of nodes.

**Open.** Whether the endpoints of found relations are expanded to the full depth or only one hop (each entry node adds a neighbourhood to the prompt; see MM-032 Question-guided graph expansion); the two numbers; whether ingest gains from it, since it mainly needs the nodes a text names. Measure with MM-026 Evaluation set for search and extraction.

---

## MM-025 Maintenance jobs revamp: **Idea** (owner, 2026-12-26)

**Goal.** Jobs that keep the graph healthy as it grows: find problems and turn each one into something a person can act on. Today `/jobs` has two LLM jobs (scanner and nugget) over one neighbourhood; they need the server LLM, which the owner's main environment lacks, and their result is text that leads to no action.

**Known so far.** Duplicate detection based on other names (owner, 2026-12-26): candidates where one node's name or alias equals another node's name or alias (MM-020 Node aliases), and later near matches by full-text or vector similarity. Each candidate becomes a merge proposal (MM-022 Node merge and split), never a direct change.

**Direction proposed.**

- Checks without an LLM first, so they run anywhere: duplicates (above); orphan nodes (no relations); nodes with no or a very short description; types no longer in the schema; relations that break the endpoint rules after a rule was tightened (MM-021 Relation endpoint rules); scope curation work (the "Scope review job" from the loose ideas, for example nodes to extend when a new business unit is added); proposals stuck in `approving` or pending for a long time (MM-004 App data store); vectors whose text differs from what Neo4j holds (finding B of MM-006 Concurrency review); the admin consistency check extended to compare the app data store's pending proposals with the proposal index (today it covers only the graph vectors, see `docs/knownIssues.md`).
- Every finding is fixed through review: a proposal, a direct reviewer edit, or a dismissal. A job never writes the graph itself (core.md).
- Findings are kept in the app data store (a `findings` area: job, target, status open / fixed / dismissed), so a dismissed finding does not come back on the next run.
- The LLM checks (today's scanner) as an MCP workflow too, so the agent does the LLM work where no server LLM exists: the prompts are available through MM-031 MCP tools for graph jobs; storing what the agent finds comes here (MM-012 Agent skills).
- On demand first. Scheduled runs are not implemented (core.md); add them only when the on-demand jobs prove useful.

**Open.** Whether the nugget job stays (MM-003 Split `App()` asks the same about the Jobs page; MM-028 Graph exploration's "remind me" view may replace it); thresholds for near-duplicate matches; whether decay detection (knowledge not confirmed for a long time) belongs here or in MM-023 Fact versioning.

---

## MM-028 Graph exploration in the UI: **Planned** (owner, 2026-12-26)

**Goal.** Explore the graph by starting small and growing it, instead of loading a capped full graph. Today the graph view loads up to 150 of the newest nodes (`getGraphPreview`), and a search fetches one node's neighbourhood. Serves the memory-aid use in Background.

**Direction proposed.**

- Start from a node (search, or a pinned node) with the number of nodes and the depth chosen on screen; the full graph view stays available with its cap.
- Double-click a node to add its neighbours to the view; collapse a node to remove what its expansion added. Double-click opens the edit dialog today, so editing moves to the side panel or a right-click menu.
- Uses the existing `GET /api/nodes/:id/neighborhood?depth=`; a node limit per expansion keeps a busy node from flooding the view.
- **"Remind me" view**: neighbourhoods not looked at for a long time, to bring back forgotten facts (today's nugget job does something similar; see MM-025 Maintenance jobs revamp). Needs a "last viewed" time per node, kept in the app data store (app data, not knowledge).
- **"What's new" feed**: recently approved changes, built on the changelog view of MM-004 App data store.

**Open.** Whether expansion state survives a reload; how "last viewed" is counted (opened in the panel, or only shown).

---

## MM-029 Source connectors: **Idea** (owner, 2026-12-26)

**Goal.** Ingest from where knowledge lives (Confluence, Jira, OneNote, more document formats) without building each channel up front: the design supports channels, and each one is built when it is needed. PDF, DOCX and DOC uploads exist today.

**Direction proposed.**

- A connector contract: list items, fetch an item's content, report what changed since the last sync, and give a link back to the source. Each channel is an adapter (`src/adapters/<channel>/`).
- Content goes through normal ingest, so everything becomes proposals for review; a connector never writes the graph. Syncing only what changed fits a graph that grows piece by piece.
- The source link is kept with the proposal, for provenance (MM-004 App data store, MM-013 Sources as truth).
- Documents are input to extraction, never searched as chunks at Ask time (Background: Positioning).
- Learn from [Flexible GraphRAG](https://stevereiner.github.io/flexible-graphrag/DATA-SOURCES/INCREMENTAL-UPDATE-AUTO-SYNC/)'s incremental sync first.

**Open.** Which channel first; how a large changed page becomes reviewable proposals (split by section?); credentials per channel on locked-down machines (see Open Risks: note-tool ingestion).

---

## MM-024 Ranking the expanded neighbourhood: **Idea** (owner, 2026-12-25)

**Goal.** Rank the nodes of the expanded neighbourhood by importance, not only by their distance from the entry nodes, so a large neighbourhood is trimmed sensibly before it reaches the prompt. It only reads, so it fits the write rules.

**Direction proposed.** Personalized PageRank started from the entry nodes, computed in MindMesh over the neighbourhood that was already fetched (it is small). No Neo4j Graph Data Science plugin, which locked-down machines may not allow; computing it in MindMesh also works with MM-009 SQLite lite store. The top N nodes go to the prompt.

**Open.** Needs a small set of real questions with expected answers first, to tell whether answers get better (MM-010 Validate on a real story can provide them); weights per relation type.

---

## MM-012 Agent skills for MCP workflows: **Idea**

**Goal.** Keep the MCP tools thin and put workflows into agent skills / prompt templates that call them: `seed-entities` (nodes only), `seed-relations` (relations between existing nodes), `impact-analysis` (dependency walk for a story), `rework-feedback` (pick up sent-back proposals, regenerate, resubmit), `ask`. Skills are cheap to change while the owner learns what they need. A skill only suggests; enforcement stays in the tools (seeding modes, see App data store). Lives in `skills/` (see Folder restructure).

**Open question.** Which agent hosts them (Agentforce, Claude Code, others) and in what format each one loads skills.

---

## MM-013 Sources as truth and provenance: **Idea**

From the v2 design ("sources as truth; graph is derived").

- Keep raw source notes append-only, as the source of truth.
- Link the source text to the nodes and relations it produced, for provenance ("why does this edge exist"). Shown on demand; not a second retrieval path at Ask time.
- Persist HITL decisions as a replayable override log, so a schema change means re-running the pipeline instead of losing curated data. Today a schema change keeps the data (types can be added; nodes keep removed types and are reported), and admin backup/restore covers disaster recovery.

**Dropped (owner, 2026-12-11).** "Start with vector RAG over documents, thumbs-up promotes facts into the graph" (`TODO.md`): MindMesh is hybrid GraphRAG, and answering from document chunks is what existing vector RAG tools do. Better entry-point retrieval is Full-text (BM25) search.

**Open questions.** Where sources come from (see MM-029 Source connectors); how much of the replay idea is still needed now that backups and restore exist. Proposal-level provenance comes first, with the App data store.

---

## MM-023 Fact versioning: **Idea** (owner, 2026-12-25; was a deferred loose idea)

**Goal.** Facts with versions and two dates: the effective date (when the fact became true) and the recorded date (when MindMesh learned it), and search as of a given date ("what was true on 1 March").

**Why it is large.** Every write closes the current version and adds a new one instead of changing it; every read, search and vector lookup filters by an as-of date; the model must extract effective dates (a new record field); ids today name one current node (`node:<name>`).

**Direction proposed.** In steps. Provenance (MM-004 App data store) keeps approved proposals with the values before and after each change, which already gives the recorded history and the changelog view. Then an optional effective date on nodes and relations. Full as-of queries only if a real need appears.

**Learn from first.** SelfGraph's `supersede` mode (a newer fact retires the older one, which keeps its history and what replaced it) and Graphiti's temporal validity on relations (Background: similar tools).

---

## MM-014 UI revamp: **Idea**

**Direction discussed.** Navigation rail (Review, Explore, Schema, Sources & Maintenance), entity search and scope filter on top. Two main views instead of a graph-plus-sidebar for everything:

- **Review**: table-first proposal review grouped by batch (approve, edit inline, merge into an existing node, reject, send back with notes, approve all clean), with an optional "show in graph" split for relation batches. Collapses to one column for live review next to VS Code.
- **Explore**: dependency-focused view (pick an entity such as Mobile Number; dependents grouped by relation type and layer, depth, scope filter), plus an **entity page** (description, grouped relations, backlinks, source excerpts, pending changes), wiki-style. A free force graph becomes a hairball past ~50 nodes, so it stays a secondary toggle.

**More for people using the graph (owner, 2026-12-26).** The entity page could come before the rest of the revamp. Filters and a legend (show or hide node and relation types and scopes, colours by type). A path between two nodes ("how is A connected to B?"; MCP has `find_paths`, the UI does not). Bookmarks: pinned nodes and saved views. Start-small exploration and the "remind me" view are MM-028 Graph exploration in the UI.

**Open questions.** Framework: stay on Preact, or Lit / Angular / LWC open source (the owner prefers separated HTML/CSS/JS files as in LWC; Lit maps closely to LWC but keeps templates in the class). The October plan was a full Angular v2 rewrite; since then v1 was refactored and is owner-reviewed, so decide whether the revamp is a rewrite or an incremental change, after using the current UI more. Decides whether Frontend TypeScript is worth doing.

---

## MM-015 Frontend TypeScript: **Idea**

**Goal.** The UI in `.ts` / `.tsx`. esbuild already handles both; add the framework's types and include the frontend in `npm run typecheck`.

**Decide with the UI revamp.** The frontend is a separate architectural component (owner, 2026-12-12). If Preact stays, convert after the `App()` split; if the framework changes, the new UI is written in TypeScript from the start and this item goes away.

---

## MM-016 Users and roles: **Idea**

**Direction from the v2 discussion.** Owner (ask, ingest, approve, edit, schema), contributor (ask and ingest; every ingest becomes a proposal; sees a pending marker on own submissions), agent (MCP; treated as a contributor, never owner, so agent writes always queue). Users with a role and a hashed password or token, kept in the app data store (`appData.users`; owner, 2026-12-23; the v2 discussion had them in config), one API middleware, no SSO or user-management UI; enforce at the API layer so MCP cannot bypass it. Record the proposer and role on every proposal. Needed for the team scale.

Also closes architecture review bug 3: the write API has no auth and the server listens on all interfaces (the owner chose user management over a bind-address fix; the `127.0.0.1` default was then brought forward into MM-027 Locked-down machine readiness, owner 2026-12-26). The admin panel already has its own password (scrypt hash, sessions, lockout); reuse that code. Users owning several spaces belongs to Spaces.

---

## MM-017 Config revamp: **Later, low priority**

Parked by the owner on 2026-12-12 until the refactor is complete: the current config works. Not discussed in detail yet; the notes below are a starting point, not an agreed design.

**Goal.** A typed, validated config that is short for the simple case and fits pluggable stores and the three deployment scales.

**Problems today** (`config.example.json`).

- No validation: a mistyped key is ignored, a missing key crashes deep inside a service.
- No defaults (an earlier decision), so the file lists every provider block, used or not, with placeholder text as values (`"leave-empty-to-use-llm-key"`).
- Misplaced or missing settings: the port is an environment variable only and there is no listen address (MM-027 Locked-down machine readiness adds one); retrieval settings are split between `rag` and `ingestion` (`contextTopK` falls back to `topK`); review settings are spread over `ingestion.mode` and `mcp.allowReviewDecisions`.
- The app writes its own config: `kg:admin:password` writes `admin.passwordHash` into the hand-edited `config.json`.
- No `version`, so shape changes cannot be migrated.

**Direction.** A TypeScript type plus zod validation at startup (zod is already a dependency of the MCP server), failing with the key path and the problem. Sections along the lines of `version`, `server` (port, host), `stores` (`graph`, `search`, `appData`, each `{ provider, ...options }`), `llm`, `embedding`, `retrieval` (`ask`, `ingest`), `review` (mode, MCP decisions), `scope`, `paths` (schema, prompts), `logging`, `admin`. Keep the `{{KEY}}` replacements model; secrets only through placeholders. A one-off migration converts an existing `config.json` (or startup names each old key and its new place). README Configuration rewritten.

**Identified: rename the `hub` provider (owner, 2026-12-23).** `hub` (LLM and embedding) is named after the LLM endpoint the project was first built against; it is a general OpenAI-compatible provider (it calls `/v1/chat/completions` and `/v1/embeddings`), so it becomes something like `openaiCompatible`: provider name, config blocks `llm.hub` / `embedding.hub`, the adapter files and README. Its connectivity check calls `/health?model=`, which is not part of the OpenAI API; the renamed provider needs a standard check (for example `GET /v1/models`) or none. The old name migrates with the rest of the config. (`custom-http` is different: it posts to a relay endpoint that forwards to the real provider.)

**Open questions.** Defaults in code for optional settings (reverses the "no hardcoded defaults" rule, but a minimal config becomes about ten lines)? Where the admin password hash lives (a separate local file the CLI owns)? Per-space config belongs to Spaces.

---

## MM-018 Edge ordering: **Deferred**

From `TODO.md` ("edges ordering / sequence"): ordered steps such as flow step 1 -> 2 -> 3 or screen order in a journey. Deferred by the owner on 2026-12-11; build it only when a real need appears.

**Owner's notes (2026-12-11).**

- It needs one more relation property, or two (order among a node's outgoing and among its incoming relations).
- It must not be part of normal extraction. The model already reasons about types, scope dimensions (`bu`, `module`) and names; an ordering column would lengthen the pipe syntax and distract that reasoning.
- So it stays separate and optional: the engine stores and handles the order, and the model sets it only when explicitly asked ("work out the edge order for node XYZ"), switched by the system prompt. Records without it keep working, and normal ingest prompts never mention it.

**Design hint for later.** Keep the main record format unchanged and add a separate optional record or tool for ordering (for example a `RELATION_ORDER` record or an MCP tool taking a node and its ordered relation ids), so only an ordering task ever sees it. An omitted order keeps the stored one, like `description`.

---

## MM-019 Spaces: **Deferred**

Deferred by the owner on 2026-12-11: a distant vision with many prerequisites (the app data store, users and roles, a database and architecture design). Kept here so the thinking is not lost.

**What it is.** One MindMesh engine serving several disconnected projects or domains, each a space with its own knowledge. The long-term vision is an evolving knowledge-management engine, a product that does not exist in the market yet. Business units inside one project are not spaces: scope dimensions already separate them within one graph (Roofing, Electrical).

**Owner's notes (2026-12-11).**

- Different spaces could use different databases (the current project on a local Neo4j and Chroma, another project on remote ones). Per-space databases would complicate things, so the first version uses one shared set of databases for all spaces. The design must keep the stores pluggable for MindMesh as a whole (see Backend TypeScript and store contracts); per-space databases, if ever needed, are built separately.
- A SQL store (SQLite) holds the HITL proposals, and each proposal id is linked to the nodes and relations it created, for provenance (see App data store).
- The schema and the customised prompts move into that SQL store too, customisable per space; the config may also be per space.
- Spaces imply user management: each user (today only the owner) has several spaces (see Users and roles).
- The whole database and architecture design needs to be thought through before building.

**Implementation notes (2026-12-25).** Medium-sized: more than passing a space name everywhere.

- Neo4j Community has one user database; one database per space needs Enterprise. On Community every node and relation carries its space and every query filters on it, and read-only `query_cypher` cannot enforce that filter on Cypher an agent writes.
- Ids include the space (`node:<space>:<name>`), or uniqueness is checked per space; otherwise two spaces cannot both have a node with the same name.
- Every entry point needs a space: web routes, MCP tools (chosen by the agent, or a default), CLIs, jobs, backup and restore, wipe and reindex. Which user may use which space comes with MM-016 Users and roles.
- A design that keeps the engine almost unchanged: one set of services per space, `createMindMesh()` called with that space's stores, schema and prompts, and chosen per request. The services already receive their stores as constructor arguments.

**Open: schema and prompts per space.** The schema could move into the app data store (change history, one per space). Prompts are tracked in git and part of the contract (changed together with the README), so the proposal is that the prompt files stay the default and the app data store holds only per-space overrides. Not decided.

**Until then.** Nothing carries a space id; the stores stay behind the contracts so a space dimension can be added later. The migration that adds it later is accepted.

---

## Open Risks

- **How Agentforce reaches the knowledge graph.** Agentforce for Developers in VS Code can use a local MCP server; an org-side Agentforce agent would need a hosted endpoint, which makes hosting a priority.
- **Hosting for the team (P2).** No shared server is available yet, and getting one may be slow. The backend is already headless (HTTP API + MCP), so hosting is a deployment task plus Users and roles.
- **Locked-down machines.** npm packages, database servers and embedding models may be unavailable; MM-009 SQLite lite store and the single-file bundle answer this, if the machine has a recent Node; MM-027 Locked-down machine readiness checks a new machine.
- **Note-tool ingestion** (a channel of MM-029 Source connectors). Organisation-managed accounts often block consent for third-party API apps; the fallback is periodic export (PDF/Word) plus diff, handed to the MCP agent.

---

## Ideas Without A Plan Yet

- **Open scope marker.** A per-dimension "others possible" flag (record token such as `bu:roofing,more`), so a node known to be Roofing but maybe also Electrical still matches Electrical filters. Dropped on 2026-11-17 because an unscoped search covers it; build only if filtered searches keep missing such nodes.
- **Source sentence per proposed record.** Shown next to the record in review. The owner judged name, type and description enough for now (more output tokens may hurt extraction); a later enhancement, or covered by Sources as truth.
- **Read-only SQL tool for the SQLite store.** The `query_cypher` counterpart for stores without Cypher; enforce read-only through the database (read-only connection), not keyword checks.

---

## Future Vision: build only when really required

Visionary ideas, kept so the thinking is not lost. Nothing here is planned: an entry is built only when a real need appears, and gets an id when it becomes an item (owner, 2026-12-27).

- **Choosing the store per kind of search** (owner, 2026-12-27). A config section that says which store does which search, instead of the fixed jobs of MM-008 Full-text search:

  ```json
  "search": {
    "graph":     { "vector": "vectorStore", "fullText": "graphStore" },
    "proposals": { "vector": "vectorStore", "fullText": "appDataStore" }
  }
  ```

  One field per kind of search, not a list of combinations, so a new store adds one allowed value instead of multiplying the cases. Each store declares `vectorSearch` and `fullTextSearch`; a setting the store does not support stops startup with a clear error. A field can be `"none"`, but not both of a pair. RRF stays in core and is not part of the setting. The `vector` field also decides where embeddings are written, so saving, Reindex and Repair must follow it. Needed only when a second store can do the same search: a vector database with BM25 built in, or the next entry.
- **Vectors inside the graph database** (owner, 2026-12-27). Neo4j has its own vector index, so it could hold the graph, the text index and the vectors, and Chroma would not be needed. Open: proposal embeddings would have no home, because embeddings never go into the app data store and unapproved facts never go into the graph (core.md); proposals would be searched by BM25 only.
- **WebMCP: the MCP tools inside the web page** (owner, 2026-12-27). The web UI registers MindMesh's tools with the browser, so an AI connected to the browser works with the open page as a coding agent works with the MCP server today: the agent reasons, MindMesh returns context and prompts, and what it submits becomes a proposal. No server LLM key and no MCP server to set up on each machine, so it fits a hosted MindMesh (P2) and machines where people may use a browser agent but not configure a local MCP server. The user sees the result in the graph beside the chat.
  - What it takes: one definition per tool for both (today they sit in `src/apps/mcp/tools`), and HTTP routes for what exists only over MCP: the context without an answer, ingest and regeneration prompts and their submits, job prompts, explore, paths, proposal search.
  - Review rule: approve and reject are not registered as tools. That is not enough, because an agent that controls the browser can click Approve itself; how a person's approval is proven has to be solved first (MM-016 Users and roles).
  - State of the API (checked 2026-12-27): the [spec](https://webmachinelearning.github.io/webmcp/) is a W3C community group draft (24 December 2026), not on the standards track. Its entry point was renamed twice in 2026 (`navigator.modelContext`, `document.modelContext`, now `window.toolManager`). [Chrome](https://developer.chrome.com/docs/ai/webmcp) offers an origin trial from version 149 and a flag for local tests. It needs a secure context: localhost works, a team server needs HTTPS.
  - Build it when the API is stable in a browser the owner uses and there is a browser agent to connect.

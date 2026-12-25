# MindMesh Roadmap

Planned work that is not started. Each item is written so a fresh session can resume it: goal, why, the design agreed so far, steps, open questions. When an item starts, copy its plan into `activeContext.md`; when it ships, delete it here and document the result in `README.md` / `codeMap.md`.

The user's own brainstorm list is `TODO.md` (scratch, user-owned; do not edit it). This file collects every planned item and idea from it, from the October v2 planning chat, and from the October architecture review (`AI-Review-2026-10-12.md`, committed for reference), so those notes are not needed to resume work. Refer to items by title, not number; numbers change when the file is reordered.

Status legend: **In progress** (started; see `activeContext.md`), **Next** (resume this first), **Planned** (direction agreed), **Idea** (needs a decision before planning), **Deferred** (owner chose to wait).

---

## Background (from the October v2 planning)

- **Primary use (P1): the owner's own impact analysis.** When a user story is groomed, the owner refreshes knowledge of the impacted area and asks a coding agent (for example Agentforce in VS Code, through MCP) for impact analysis using the graph, to catch indirect functional and technical dependencies he may have forgotten. **P2: the team**, blocked by hosting (no reachable server inside the owner's corporate network). The owner may later cover several business-unit projects.
- **Why v1 went unused (diagnosis):** HITL friction (every fact gated, review on a separate page in small cards); precision (colloquial prose gives "commonly true, technically wrong" edges); fear of wipe-and-reingest on schema changes; source starvation (documentation lives in OneNote); vectors used only as an entry point; the owner did not understand the code. Since then the code was refactored, tested, documented and is owner-reviewed, so the planned Angular v2 rewrite is replaced by incremental work on v1 unless the owner reopens it (see UI revamp).
- **Usage split:** MCP is the main path (the agent does the LLM work; a server LLM key is hard to get in the owner's main environment). The UI is for seeing and deciding: graph, review, schema, maintenance.
- **Two knowledge layers:** a technical layer (Apex, Aura, LWC, flows, objects, fields and their references) that should be parsed from Salesforce metadata, exact and shared across units; a functional layer (rules, journeys, rationale, defects, unit-specific behavior) extracted from prose with HITL. Functional nodes are unit-specific; technical nodes are shared because there is one artefact. One graph. Vector similarity never creates edges.
- **Positioning (owner, 2026-12-11):** MindMesh is a hybrid GraphRAG product, not a vector RAG one; plenty of vector RAG tools exist. Vectors and full-text search find the entry points; the curated graph carries the knowledge. Retrieval work improves how entry points are found, not how much prose is retrieved.
- **Three deployment scales (owner, 2026-12-11).** Individual (one machine, or a client VM where npm packages, database servers and embedding models may be unavailable), team (about 10 people on a corporate VM or server), global (a hosted product; distant). One engine for all three; only the store providers and their capabilities differ. Long-term vision: an evolving knowledge-management engine, open-source utility or platform (see Spaces).

## Order (agreed 2026-12-12)

**Done so far** (details in `activeContext.md` and git history): identifying details removed and project guidance from the schema (`2cc5919`, 2026-12-12); Phase 0 cleanup, the Sigma renderer removed and safe schema file writes (`9198fc6`, 2026-12-19); Phase 1 step 1, the folder restructure into `src/core`, `src/adapters`, `src/apps` (branch `refactor/folder-restructure`, 2026-12-19, merged into `master`; layout in README Important Files and codeMap). The two script-style checks moved to `test/` as they are (`test/testParser.ts`, `test/mcpSmokeTest.ts`); splitting them is part of Modularize the backend. On the same branch: the composition root moved to `src/bootstrap/createMindMesh.ts` and generic helpers to `src/shared/`, with `test/layers.test.ts` enforcing the layer rules (2026-12-19). Phase 1 step 2, the backend and tests in TypeScript with store contracts, capabilities and lazy drivers (branch `refactor/typescript`, merged into `master` 2026-12-21). Phase 1 step 3, Modularize the backend (branch `refactor/modularize`, merged into `master` 2026-12-22).

**Phase 1: restructure and TypeScript** (no new features; tests green after every step)

1. ~~Folder restructure (moves only)~~: done.
2. ~~Backend TypeScript and store contracts~~: done.
3. ~~Modularize the backend~~: done.
4. Split `App()` into hooks and pages (only if Preact stays; see UI revamp).

Why this order (owner, 2026-12-12): the moves come first because they are mechanical and git keeps each file's history through a pure move. TypeScript comes before the deeper refactor, so the compiler catches broken call sites while services are split; refactoring first and converting afterwards would touch every file twice, the risky time without the safety net.

**Phase 2: features on the new base**

5. App data store (SQLite), starting with proposals: first version done (proposals in SQLite); the follow-ups listed in the item remain.
6. Full-text (BM25) search in hybrid retrieval.
7. SQLite lite store.

**Phase 3: by need**: Lower HITL friction, Agent skills, Sources as truth, UI revamp (with Frontend TypeScript), Users and roles. **Later, low priority**: Config revamp (the current config works; includes renaming the `hub` provider to OpenAI-compatible). **Deferred**: Edge ordering, Spaces.

**Alongside, any time:** Validate on one real groomed story. It uses the current MCP tools, so it does not wait for the refactor, and its result says which Phase 3 items matter. Store contract tests and test revamp: independent of the Phase 2 items (the app data store writes its own tests). Concurrency review: before several reviewers or agents work at once (Users and roles), and its proposal part with provenance. Logging revamp: any time; best before the next large service change, since it touches every service signature that carries a logger.

---

## Backend TypeScript and store contracts: **Done** (branch `refactor/typescript`, merged into `master` 2026-12-21)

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

## Modularize the backend: **Done** (branch `refactor/modularize`, merged into `master` 2026-12-22; steps and checks in `activeContext.md`)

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

## Split `App()` into hooks and pages: **Planned**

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
- Keep the Jobs page? Its jobs need the server LLM, which is unavailable in the owner's main environment.

---

## App data store (SQLite), starting with proposals: **First version done** (branch `feature/app-data-store`, 2026-12-24; steps and checks in `activeContext.md`)

**Goal.** One store for the data the app itself needs, separate from the knowledge: proposals first, later users, spaces and everything else the app keeps (owner, 2026-12-23). Today proposals live as Chroma documents parsed by section markers, with flat metadata. That is awkward for batches, provenance, history, and agent feedback, and proposals cannot be rebuilt if the collection is lost. Also the LLM's pipe text is the storage format: every read parses it again, and any change to the record syntax becomes a data migration (review finding B).

**Three stores (owner, 2026-12-23).** `GraphStore`: the knowledge graph, source of truth for knowledge. `AppDataStore`: source of truth for app data. `VectorStore`: derived embeddings only (nodes, relations, and pending proposals for the pending-context retrieval), so everything in it can be rebuilt from the other two; optional later when the graph database has its own vector index (separate decision). This replaces the `ProposalStore` half of today's `VectorStore` (`SearchStore & ProposalStore`, both Chroma) and ends core.md's exception that proposals live only in Chroma and cannot be rebuilt (update core.md with it).

**Direction.** An `AppDataStore` contract with one small interface per area, so the contract grows area by area instead of becoming one large interface: `appData.proposals` now; later `users` (Users and roles), `spaces`, per-space schema and prompts (Spaces), and possibly the admin audit log (a JSONL file today) and admin sessions (in memory today, so a restart logs out). One SQLite file through Node's built-in `node:sqlite` (no npm package, no server; works on v24.18.1, check its stability status). Only the SQLite implementation is built (owner, 2026-12-23); the contract stays an interface so another database can be added later. Store structured records; render pipe text only for prompts and display. Versioned migrations from the first version (`PRAGMA user_version` plus numbered migration steps), because users and spaces will add tables and MindMesh has no migration system yet. Backups already carry proposals (backup v2); the restore path writes to the new store. No space id for now (see Spaces).

**Tests.** A test file that calls the store directly (migrations from an empty and from an older database, list order and paging, filters, provenance links, delete) on a SQLite `:memory:` database, so it runs in `npm test` with no service and runs the real SQL. The existing web API and MCP tests switch their proposals from the fake Chroma client to SQLite `:memory:` in `createTestServices()`, so they cover the new store too. Written with the store, as part of its done-when; the harness of Store contract tests and test revamp can be reused for it.

**Steps.** The contract and the SQLite store with its migrations and tests; migrate existing proposals from Chroma; switch `HitlService` (web and MCP go through it); backup and restore; pending-proposal embeddings rebuilt by `kg:reindex-vectors`; README, codeMap, core.md.

**First version (2026-12-24).** Done: the contract, the SQLite store with migrations, `ProposalStorage` as the one gate (SQLite first, then the Chroma proposal index), backup and restore, the index rebuilt by `kg:reindex-vectors` and the admin reindex, `data/appdata` (Chroma stays in `./chroma`, started with plain `chroma run`), docs. Owner decisions for it (2026-12-23): the body stays the pipe text (structured records are the next step of this item, with the HITL editor); no migration of existing Chroma proposals (the owner had none worth keeping; old entries are skipped); approved and rejected proposals are still deleted (provenance below decides whether to keep them). Still open: structured records (review finding B), and the list below.

**What a real store enables (decide which to build with it).**

- **Provenance** (agreed direction, owner 2026-12-11 and 2026-12-24): approving a proposal keeps it in the app data store (status `approved`, with the reviewer and time; rejected ones possibly kept with the reason) instead of deleting it, and every node and relation it created or changed records that proposal's id, so the app data store holds where each fact came from and "which ingestion produced this node" can be answered. Needs: a link table in the app data store (proposal id <-> node / relation id, the operation), the lists and search filtering on `pending`, the proposal index keeping only pending ones, backup and restore carrying approved proposals, and a decision on what a graph delete does to the links. The first version still deletes approved and rejected proposals (owner, 2026-12-23).
  - **Claim before deciding** (owner, 2026-12-25; fixes the known issue "Approving and rejecting the same proposal at the same time"). Approve and reject first move the proposal out of `pending` with one conditional update (`UPDATE ... SET status = 'approving' WHERE id = ? AND status = 'pending'`; SQLite has no row locks, so the condition in the same statement is the lock). Only the request whose update changed a row goes on; the other gets 409 `PROPOSAL_NOT_PENDING`. Approve then writes the graph and sets `approved`; when the graph write fails it sets the proposal back to `pending`, so the reviewer can fix and retry. A proposal left in `approving` by a crash is shown to reviewers as stuck, with a way to retry or release it. A claim by delete (`DELETE ... WHERE status = 'pending'`) was considered for the first version and not used: a failed or crashed graph write would then lose the proposal.
- Regeneration history (original + latest variant was discussed) and the reject reason kept (MCP `reject_proposal` logs it to stderr only).
- **Batches**: a source document and topic label per submission, grouped in review.
- **Seeding modes** on MCP `submit_ingest`: `nodes` / `relations` / `full`, rejecting records that do not match. A skill can ask for nodes only, but the tool must enforce it. Supports nodes-first seeding: first what exists, later how it connects.
- **Send back with comment**: reviewer notes exist; an agent-side listing of sent-back proposals (`get_feedback`) lets a rework skill pick them up.
- Proposer on every proposal (already stored as the author) and, with Users and roles, the role.

---

## Store contract tests and test revamp: **Planned**

**Why.** `npm test` (269 tests on 2026-12-24) runs the whole app on an in-memory graph store, and nothing checks that it behaves like Neo4j; if the two drift apart, the tests pass while the real app is wrong. The Neo4j store itself (`neo4jGraphStore.ts`, `neo4jRecords.ts`, about 1,070 lines) is never loaded by `npm test`; only the live checks (`kg:test-db`, `node test/mcpSmokeTest.ts`) touch it. Coverage on 2026-12-22 (`npm run test:coverage`): 87.8% of lines in the files the tests load, about 75% of the backend.

**Direction.** Contract tests: one set of tests written once against a store contract and run against every implementation of it (`graphStoreContract(name, createStore)`), calling store methods directly: deleting a node deletes its relations, a scope filter matches a node that does not state the dimension, exact matches first in `searchNodes`, a payload apply replaces only the stated scope dimensions, ids stay unique, and so on (roughly 30-50 tests). Runs in `npm test` against the in-memory store (proving the fake the other tests rely on), and as an opt-in command (`npm run test:neo4j`) against a throwaway Neo4j, for example a Docker container, never the owner's data; skipped when no Neo4j is running. Later stores (the SQLite graph store of SQLite lite store) run the same tests. Not a copy of the existing tests: those test MindMesh's logic and stay on the in-memory store. Mocking the Neo4j driver was considered and rejected: a fake session accepts any Cypher, so it would not catch a broken query.

**Also.** Unit tests for `neo4jRecords.ts` (pure functions, driver value types, no connection); optional CI (GitHub Actions running `npm test` and `npm run typecheck`; the repo has none).

**Features that work but have no tests** (coverage 2026-12-24, `npm run test:coverage`: 88% of lines in the files the tests load). Each can be tested with the existing helpers unless noted:

- Graph jobs (`src/core/jobs/kgJobsService.ts`, 35%): only the no-LLM 501 is tested. Untested: choosing the selected or random neighborhood, the scanner and nugget prompts, the result.
- MCP resources (`src/apps/mcp/resources.ts`, 59% of lines, 14% of functions): reading `mindmesh://schema`, `mindmesh://graph`, `mindmesh://hitl/notes`, `mindmesh://nodes/{nodeId}`, `mindmesh://relations/{relationId}` (the live smoke test reads only the schema).
- Graph read routes (`src/apps/api/graphRoutes.ts`, 73%): `GET /api/graph`, `/api/nodes/search`, `/api/nodes/:id/neighborhood`, `/api/nodes/:id/relations`.
- HITL preview (`src/core/proposals/proposalPreview.ts`, 79%): the overlay when a proposal's relation points at a node that exists only in that proposal (`ensurePendingEndpointNode()`).
- LLM and embedding providers (31-61%): hub embeddings, the custom HTTP relay, parts of hub chat and Ollama; needs a fake HTTP server (a local `node:http` listener in the test).
- Not loaded by `npm test` at all: the Neo4j store (the contract tests above) and the CLIs (thin wrappers; a test per CLI only if one grows logic).

**Open.** Whether Docker is available on the owner's machine.

---

## Concurrency review: **Planned** (owner, 2026-12-25)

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

## Logging revamp: **Planned** (owner, 2026-12-25)

**Why.** The owner does not like the current design. There are two mechanisms: `console.log` progress lines (`logStep()`; stderr only in the MCP process, through `routeConsoleToStderr()`), and a `DebugLogger` object that writes one trace file per request (`ingest-*.log`, `ask-*.log`, `ingest-regenerate-*.log`), created at the entry point and passed by hand through the services (115 references in 9 files on 2026-12-25). It is passed because each request has its own file: one shared logger instance could not tell which of two concurrent requests a line belongs to.

**Direction.** One global `log` module that any code imports, with no logger parameters, and `AsyncLocalStorage` (Node's built-in `node:async_hooks`) for the request context: the route or MCP tool starts a context once (request id, scope, the trace file when `logging` enables that scope), and `log.debug()` / `log.info()` / `log.warn()` / `log.error()` anywhere below find the current request's trace through every `await`. Levels; output always to stderr (so the MCP stdout rule holds by design); structured lines with the request id; the per-request trace file kept for debugging prompts and LLM answers. The `console.log` progress lines and the `debugLogger` parameters go away. No logging package unless the module grows past what a small file does well.

**Tests.** A test that two overlapping requests write to their own traces; a test that nothing reaches stdout (as for the MCP console today).

**Open.** Whether the admin audit log (a JSONL file) moves onto the same module or stays separate; log rotation and retention.

---

## Full-text (BM25) search in hybrid retrieval: **Planned**

**Goal.** Retrieval is vector-only today (Chroma entry nodes; MCP `search_nodes` text mode is a `CONTAINS` scan). Embeddings match exact identifiers badly: Apex class and component API names (`AccountHelper`), field names, error codes. Since node name prefixes, ingest must find an existing `apex_…` node to reuse its name, so missing it creates a duplicate. Marked very important in `TODO.md`.

**Direction (proposed).** The `fullTextSearch` capability. Neo4j: a full-text index (Lucene, BM25 scoring) on `KnowledgeNode` `label`, `name` and `description`, created with the constraints. SQLite lite store: FTS5 with `bm25()` (checked on v24.18.1). Merge full-text and vector hits (for example reciprocal rank fusion) for Ask entry nodes, ingest context, and MCP `search_context` / `search_nodes`; with full-text only (no embeddings), use it alone. Honour the scope filter.

**Open questions.** Fusion method and weights; whether relations get a full-text index too; whether the admin query console gets a full-text tab.

---

## SQLite lite store: **Planned**

**Goal.** Run MindMesh with no database server, no npm database driver and no embedding model: the individual scale and client VMs (owner, 2026-12-11).

**Owner's note (2026-12-23).** What was meant: a small home-made graph database, nodes and relations in plain SQLite tables with no Cypher, implementing `GraphStore`, for an environment with neither a graph database nor a vector database. The design is still open and will be worked out when this item starts.

**Direction.** One SQLite file through `node:sqlite`: nodes and relations tables (graph store; graph walks and paths through recursive CTEs, checked on v24.18.1), FTS5 for search (BM25, no embeddings), next to the app data store (same file or a separate one, to decide). Capabilities: no `cypher` (so no `query_cypher`; a read-only SQL tool may come later), no `semanticSearch` unless an embedding provider is configured. Chosen over JSON files with an in-memory cache: SQLite gives atomic writes and indexes without writing cache-sync and crash-safety code.

**Deployment.** esbuild bundles the server and the MCP server into one JS file; the lazy driver loading keeps Neo4j and Chroma out of it. A client VM then needs Node (24 recommended; `node:sqlite` needs 22.13 or later), the bundle, the `public` folder, a config and the schema. Check the client VM's Node version early.

**Steps.** Implement `GraphStore` and `SearchStore` on SQLite against the contracts, run the store contract tests (Store contract tests and test revamp) and the existing test suite against it, the bundle script, a README section per deployment scale. Admin backup and restore work unchanged (they go through the contracts).

---

## Validate on one real groomed story: **Idea**

**Goal.** Prove the knowledge graph catches indirect dependencies the owner would miss, before investing in the larger product items.

**Plan from the v2 discussion.**

1. Pull Salesforce metadata for only the area one story touches (components, classes, flows, fields, page assignments) and build that technical slice deterministically with a small parser. Node names follow the schema's name prefixes (`withNamePrefix()`: `apex_account_helper`, label = the exact API name), and the parser's output goes through the normal proposal path (or `auto` mode), never straight to the store.
2. Add the functional knowledge for that area through ingest + HITL (MCP agent, nodes first).
3. Run the agent's impact analysis with and without the knowledge graph and compare what each catches. If the graph catches at least one missed indirect dependency, continue with the product items; if not, rethink before building more.

Needs no code change: the current MCP tools cover dependency walks (`explore_graph` with `direction`, `find_paths`). Can run during any phase.

---

## Lower HITL friction: **Idea**

From `TODO.md` ("diffuse HITL", AI-assisted review) and the v2 diagnosis (HITL friction was the first reason v1 went unused). Pieces, each buildable alone:

- **Tiered HITL (severity levels).** The first tier is done: `auto` mode applies only clean creates and updates; any ambiguity, contradiction, or delete goes to review. Next: the LLM emits a severity per signal (for example `AMBIGUITY:HIGH:<reason>`, levels HIGH / MEDIUM / LOW); HIGH and MEDIUM need HITL, LOW can auto-apply. Needs a prompt change, a parser for the level, and a rule change in `reviewReasons()`.
- **Inline review where you ingest.** After an ingest, the chat panel shows the proposal as a compact diff (creates / updates / deletes / flags) with approve or reject per row, inline edit and "approve all clean"; the HITL page stays as the inbox for agent and contributor submissions and deferred items.
- **Duplicate handling.** A possible-duplicate badge on a proposed node (closest existing nodes by name and meaning) and a **merge into existing node** action that rewrites the proposal's references to the existing name.
- **AI-assisted review.** Regenerate with notes exists (UI and MCP). Further: successive prompts that add facts to, or modify, an open proposal instead of re-extracting it.
- **Similarity hints.** Vector similarity may propose a relation as a HITL proposal, never create one.

---

## Agent skills for MCP workflows: **Idea**

**Goal.** Keep the MCP tools thin and put workflows into agent skills / prompt templates that call them: `seed-entities` (nodes only), `seed-relations` (relations between existing nodes), `impact-analysis` (dependency walk for a story), `rework-feedback` (pick up sent-back proposals, regenerate, resubmit), `ask`. Skills are cheap to change while the owner learns what he needs. A skill only suggests; enforcement stays in the tools (seeding modes, see App data store). Lives in `skills/` (see Folder restructure).

**Open question.** Which agent hosts them (Agentforce, Claude Code, others) and in what format each one loads skills.

---

## Sources as truth and provenance: **Idea**

From the v2 design ("sources as truth; graph is derived").

- Keep raw source notes append-only, as the source of truth.
- Link the source text to the nodes and relations it produced, for provenance ("why does this edge exist"). Shown on demand; not a second retrieval path at Ask time.
- Persist HITL decisions as a replayable override log, so a schema change means re-running the pipeline instead of losing curated data. Today a schema change keeps the data (types can be added; nodes keep removed types and are reported), and admin backup/restore covers disaster recovery.

**Dropped (owner, 2026-12-11).** "Start with vector RAG over documents, thumbs-up promotes facts into the graph" (`TODO.md`): MindMesh is hybrid GraphRAG, and answering from document chunks is what existing vector RAG tools do. Better entry-point retrieval is Full-text (BM25) search.

**Open questions.** Where sources come from (see OneNote below); how much of the replay idea is still needed now that backups and restore exist. Proposal-level provenance comes first, with the App data store.

---

## UI revamp: **Idea**

**Direction discussed.** Navigation rail (Review, Explore, Schema, Sources & Maintenance), entity search and scope filter on top. Two main views instead of a graph-plus-sidebar for everything:

- **Review**: table-first proposal review grouped by batch (approve, edit inline, merge into an existing node, reject, send back with notes, approve all clean), with an optional "show in graph" split for relation batches. Collapses to one column for live review next to VS Code.
- **Explore**: dependency-focused view (pick an entity such as Mobile Number; dependents grouped by relation type and layer, depth, scope filter), plus an **entity page** (description, grouped relations, backlinks, source excerpts, pending changes), wiki-style. A free force graph becomes a hairball past ~50 nodes, so it stays a secondary toggle.

**Open questions.** Framework: stay on Preact, or Lit / Angular / LWC open source (the owner prefers separated HTML/CSS/JS files as in LWC; Lit maps closely to LWC but keeps templates in the class). The October plan was a full Angular v2 rewrite; since then v1 was refactored and is owner-reviewed, so decide whether the revamp is a rewrite or an incremental change, after using the current UI more. Decides whether Frontend TypeScript is worth doing.

---

## Frontend TypeScript: **Idea**

**Goal.** The UI in `.ts` / `.tsx`. esbuild already handles both; add the framework's types and include the frontend in `npm run typecheck`.

**Decide with the UI revamp.** The frontend is a separate architectural component (owner, 2026-12-12). If Preact stays, convert after the `App()` split; if the framework changes, the new UI is written in TypeScript from the start and this item goes away.

---

## Users and roles: **Idea**

**Direction from the v2 discussion.** Owner (ask, ingest, approve, edit, schema), contributor (ask and ingest; every ingest becomes a proposal; sees a pending marker on own submissions), agent (MCP; treated as a contributor, never owner, so agent writes always queue). Users with a role and a hashed password or token, kept in the app data store (`appData.users`; owner, 2026-12-23; the v2 discussion had them in config), one API middleware, no SSO or user-management UI; enforce at the API layer so MCP cannot bypass it. Record the proposer and role on every proposal. Needed for the team scale.

Also closes architecture review bug 3: the write API has no auth and the server listens on all interfaces (the owner chose user management over a bind-address fix; the Config revamp's `server.host` gives a `127.0.0.1` stopgap). The admin panel already has its own password (scrypt hash, sessions, lockout); reuse that code. Users owning several spaces belongs to Spaces.

---

## Config revamp: **Later, low priority**

Parked by the owner on 2026-12-12 until the refactor is complete: the current config works. Not discussed in detail yet; the notes below are a starting point, not an agreed design.

**Goal.** A typed, validated config that is short for the simple case and fits pluggable stores and the three deployment scales.

**Problems today** (`config.example.json`).

- No validation: a mistyped key is ignored, a missing key crashes deep inside a service.
- No defaults (an earlier decision), so the file lists every provider block, used or not, with placeholder text as values (`"leave-empty-to-use-llm-key"`).
- Misplaced or missing settings: the port is an environment variable only and there is no listen address; retrieval settings are split between `rag` and `ingestion` (`contextTopK` falls back to `topK`); review settings are spread over `ingestion.mode` and `mcp.allowReviewDecisions`.
- The app writes its own config: `kg:admin:password` writes `admin.passwordHash` into the hand-edited `config.json`.
- No `version`, so shape changes cannot be migrated.

**Direction.** A TypeScript type plus zod validation at startup (zod is already a dependency of the MCP server), failing with the key path and the problem. Sections along the lines of `version`, `server` (port, host), `stores` (`graph`, `search`, `appData`, each `{ provider, ...options }`), `llm`, `embedding`, `retrieval` (`ask`, `ingest`), `review` (mode, MCP decisions), `scope`, `paths` (schema, prompts), `logging`, `admin`. Keep the `{{KEY}}` replacements model; secrets only through placeholders. A one-off migration converts an existing `config.json` (or startup names each old key and its new place). README Configuration rewritten.

**Identified: rename the `hub` provider (owner, 2026-12-23).** `hub` (LLM and embedding) is named after the owner's hackathon LLM endpoint, where the project started; it is a general OpenAI-compatible provider (it calls `/v1/chat/completions` and `/v1/embeddings`), so it becomes something like `openaiCompatible`: provider name, config blocks `llm.hub` / `embedding.hub`, the adapter files and README. Its connectivity check calls `/health?model=`, which is not part of the OpenAI API; the renamed provider needs a standard check (for example `GET /v1/models`) or none. The old name migrates with the rest of the config. (`custom-http` is different: it posts to a relay endpoint that forwards to the real provider.)

**Open questions.** Defaults in code for optional settings (reverses the "no hardcoded defaults" rule, but a minimal config becomes about ten lines)? Where the admin password hash lives (a separate local file the CLI owns)? Per-space config belongs to Spaces.

---

## Edge ordering: **Deferred**

From `TODO.md` ("edges ordering / sequence"): ordered steps such as flow step 1 -> 2 -> 3 or screen order in a journey. Deferred by the owner on 2026-12-11; build it only when a real need appears.

**Owner's notes (2026-12-11).**

- It needs one more relation property, or two (order among a node's outgoing and among its incoming relations).
- It must not be part of normal extraction. The model already reasons about types, scope dimensions (`bu`, `module`) and names; an ordering column would lengthen the pipe syntax and distract that reasoning.
- So it stays separate and optional: the engine stores and handles the order, and the model sets it only when explicitly asked ("work out the edge order for node XYZ"), switched by the system prompt. Records without it keep working, and normal ingest prompts never mention it.

**Design hint for later.** Keep the main record format unchanged and add a separate optional record or tool for ordering (for example a `RELATION_ORDER` record or an MCP tool taking a node and its ordered relation ids), so only an ordering task ever sees it. An omitted order keeps the stored one, like `description`.

---

## Spaces: **Deferred**

Deferred by the owner on 2026-12-11: a distant vision with many prerequisites (the app data store, users and roles, a database and architecture design). Kept here so the thinking is not lost.

**What it is.** One MindMesh engine serving several disconnected projects or domains, each a space with its own knowledge. The long-term vision is an evolving knowledge-management engine, a product that does not exist in the market yet. Business units inside one project are not spaces: scope dimensions already separate them within one graph (Roofing, Electrical).

**Owner's notes (2026-12-11).**

- Different spaces could use different databases (the current project on a local Neo4j and Chroma, another project on remote ones). Per-space databases would complicate things, so the first version uses one shared set of databases for all spaces. The design must keep the stores pluggable for MindMesh as a whole (see Backend TypeScript and store contracts); per-space databases, if ever needed, are built separately.
- A SQL store (SQLite) holds the HITL proposals, and each proposal id is linked to the nodes and relations it created, for provenance (see App data store).
- The schema and the customised prompts move into that SQL store too, customisable per space; the config may also be per space.
- Spaces imply user management: each user (today only the owner) has several spaces (see Users and roles).
- The whole database and architecture design needs to be thought through before building.

**Until then.** Nothing carries a space id; the stores stay behind the contracts so a space dimension can be added later. The migration that adds it later is accepted.

---

## Open Risks

- **How Agentforce reaches the knowledge graph.** Agentforce for Developers in VS Code can use a local MCP server; an org-side Agentforce agent would need a hosted endpoint, which makes hosting a priority.
- **Hosting for the team (P2).** No local server is reachable inside the owner's corporate network (port forwarding blocked); a VM accepting HTTP is possible but slow to get. The backend is already headless (HTTP API + MCP), so hosting is a deployment task plus Users and roles.
- **Client VMs.** npm packages, database servers and embedding models may be unavailable; the SQLite lite store and the single-file bundle answer this, if the VM has a recent Node.
- **OneNote ingestion.** The corporate Microsoft 365 tenant likely blocks Microsoft Graph app consent; the fallback is periodic export (PDF/Word) plus diff, handed to the MCP agent.

---

## Ideas Without A Plan Yet

- **LLM query rewriting for Ask follow-ups.** Removed as dead code. If wanted, do it agent-side for MCP, or as an optional server step when an LLM is configured.
- **Open scope marker.** A per-dimension "others possible" flag (record token such as `bu:roofing,more`), so a node known to be Roofing but maybe also Electrical still matches Electrical filters. Dropped on 2026-11-17 because an unscoped search covers it; build only if filtered searches keep missing such nodes.
- **Scope review job.** An on-demand job on `/jobs` listing scope curation work (for example nodes to extend when a new business unit is added), each row fixed by a direct reviewer edit. Deferred on 2026-11-17.
- **Source sentence per proposed record.** Shown next to the record in review. The owner judged name, type and description enough for now (more output tokens may hurt extraction); a later enhancement, or covered by Sources as truth.
- **Read-only SQL tool for the SQLite store.** The `query_cypher` counterpart for stores without Cypher; enforce read-only through the database (read-only connection), not keyword checks.
- **Agentic Ask on the server.** Covered by MCP (owner, 2026-12-11): the agent plans its own retrieval with `search_context`, `explore_graph`, `find_paths` and read-only `query_cypher`. Only if a server LLM is ever used for Ask: parameterized Cypher templates over free-form Cypher, GraphRAG techniques (Microsoft GraphRAG, AgentiGraph; community summaries, local and global search).
- **Fact versioning: Deferred.** Past values queryable over time. Too complex for now; build only if needed.

# MindMesh Roadmap

Planned work that is not started. Each item is written so a fresh session can resume it: goal, why, the design agreed so far, steps, open questions. When an item starts, copy its plan into `activeContext.md`; when it ships, delete it here and document the result in `README.md` / `codeMap.md`.

The user's own brainstorm list is `TODO.md` (scratch, user-owned; do not edit it). This file collects every planned item and idea from it, from the October v2 planning chat, and from the October architecture review (`AI-Review-2026-10-12.md`, committed for reference), so those notes are not needed to resume work. Refer to items by title, not number; numbers change when the file is reordered.

Status legend: **Next** (resume this first), **Planned** (direction agreed), **Idea** (needs a decision before planning), **Deferred** (owner chose to wait).

---

## Background (from the October v2 planning)

- **Primary use (P1): the owner's own impact analysis.** When a user story is groomed, the owner refreshes knowledge of the impacted area and asks a coding agent (Agentforce or SASVA in VS Code, through MCP) for impact analysis using the graph, to catch indirect functional and technical dependencies he may have forgotten. **P2: the team**, blocked by hosting (no reachable server inside the org network). The owner may later cover several business-unit projects.
- **Why v1 went unused (diagnosis):** HITL friction (every fact gated, review on a separate page in small cards); precision (colloquial prose gives "commonly true, technically wrong" edges); fear of wipe-and-reingest on schema changes; source starvation (documentation lives in OneNote); vectors used only as an entry point; the owner did not understand the code. Since then the code was refactored, tested, documented and is owner-reviewed, so the planned Angular v2 rewrite is replaced by incremental work on v1 unless the owner reopens it (see UI revamp).
- **Usage split:** MCP is the main path (the agent does the LLM work; a server LLM key is hard to get at work). The UI is for seeing and deciding: graph, review, schema, maintenance.
- **Two knowledge layers:** a technical layer (Apex, Aura, LWC, flows, objects, fields and their references) that should be parsed from Salesforce metadata, exact and shared across units; a functional layer (rules, journeys, rationale, defects, unit-specific behavior) extracted from prose with HITL. Functional nodes are unit-specific; technical nodes are shared because there is one artefact. One graph. Vector similarity never creates edges.
- **Long-term vision:** an evolving knowledge-management engine usable across projects and domains (see Spaces).
- **Positioning (owner, 2026-12-11):** MindMesh is a hybrid GraphRAG product, not a vector RAG one; plenty of vector RAG tools exist. Vectors (and full-text search) find the entry points; the curated graph carries the knowledge. Retrieval work improves how entry points are found, not how much prose is retrieved.

## Suggested order

1. Remove the Sigma renderer (small, decided).
2. Safe schema file writes (small).
3. Full-text (BM25) search in hybrid retrieval.
4. Move HITL proposals out of Chroma (**Next** for larger work).
5. Split `App()` into hooks and pages.
6. Validate on one real groomed story, with the metadata parser. Its result decides how much of the product items below to build, and in which order.
7. Then, by need: Lower HITL friction, Agent skills, Sources as truth, UI revamp, Users and roles, Folder restructure. Edge ordering and Spaces only when needed.

---

## Remove the Sigma renderer: **Planned**

**Goal.** Drop the Graphology + Sigma renderer and keep NeoVis only. Decided by the owner on 2026-11-19: Sigma is no longer maintained (it already lacks the hover tooltip, so it shows no scope), and new graph features target NeoVis only.

**Steps.** Delete `components/graph/GraphPreview.js` and `GraphRendererToggle.js`, the renderer state and toggle in `app.js` (and the four renderer blocks, or do this together with Split `App()` step 2), the Sigma/Graphology dependencies in `package.json` (`sigma`, `@sigma/edge-curve`, `graphology*`), the Sigma styles in `styles.css`; update README (Runtime Stack, Web UI) and codeMap (Web UI). Check: bundle builds and shrinks, lint, the jsdom render of all routes, manual click-through on `/` and `/hitl`.

---

## Safe schema file writes: **Planned**

**Goal.** `src/schema/graphSchema.js` writes the schema file with a plain `writeFileSync` (two places). Three paths write it: the schema editor, approval (merging type suggestions) and admin restore, from the web process and the MCP process. A crash mid-write can leave a broken file, and the last writer wins. (Architecture review finding E.)

**Steps.** Write to a temp file in the same folder and rename it over the schema file; one helper used by both write sites. Optional: re-read and compare before writing to detect a concurrent change. The other half of finding E (reporting types in the graph that the schema no longer has) is done: admin Schema health and MCP `get_schema` (`unapprovedTypesInGraph`).

---

## Full-text (BM25) search in hybrid retrieval: **Planned**

**Goal.** Retrieval is vector-only today (Chroma entry nodes; MCP `search_nodes` text mode is a `CONTAINS` scan). Embeddings match exact identifiers badly: Apex class and component API names (`AccountHelper`), field names, error codes. Since node name prefixes, ingest must find an existing `apex_…` node to reuse its name, so missing it creates a duplicate. Marked very important in `TODO.md`.

**Direction (proposed).** A Neo4j full-text index (Lucene, BM25 scoring) on `KnowledgeNode` `label`, `name` and `description`, created with the constraints. Merge its hits with the vector hits (for example reciprocal rank fusion) for Ask entry nodes, ingest context, and MCP `search_context` / `search_nodes`. Honour the scope filter. No new service.

**Open questions.** Fusion method and weights; whether relations get a full-text index too; whether the admin vector-match console gets a full-text tab.

---

## Move HITL proposals out of Chroma: **Next**

**Goal.** Proposals live as Chroma documents parsed by section markers, with flat metadata. That is awkward for batches, provenance, history, and agent feedback, and proposals cannot be rebuilt if the collection is lost. Also the LLM's pipe text is the storage format: every read parses it again, and any change to the record syntax becomes a data migration (review finding B).

**Direction.** A small proposal store, for example SQLite through Node's built-in `node:sqlite` (no native module, no server; check its stability status in the installed Node version) or JSON files. Store structured records; render pipe text only for prompts and display. Keep embedding pending proposals in Chroma only for the pending-context retrieval. Behind a store interface picked by config, like the graph and vector providers. Backups already carry proposals (backup v2); the restore path must write to the new store. No space id for now (see Spaces).

**Steps.** Define the store interface (the existing `upsertHitlNote` / `listHitlNotes` / `getHitlNote` / `deleteHitlNotes` / `queryHitlNotes` set plus batches), implement it, migrate existing notes, switch `HitlService` (web and MCP go through it), backup and restore.

**What a real store enables (decide which to build with it).**

- **Provenance**: approved proposals are kept, and nodes and relations record the proposal ids that created or changed them, so "which ingestion produced this node" can be answered (owner's note, 2026-12-11).
- Regeneration history (original + latest variant was discussed) and the reject reason kept (MCP `reject_proposal` logs it to stderr only).
- **Batches**: a source document and topic label per submission, grouped in review.
- **Seeding modes** on MCP `submit_ingest`: `nodes` / `relations` / `full`, rejecting records that do not match. A skill can ask for nodes only, but the tool must enforce it. Supports nodes-first seeding: first what exists, later how it connects.
- **Send back with comment**: reviewer notes exist; an agent-side listing of sent-back proposals (`get_feedback`) lets a rework skill pick them up.
- Proposer on every proposal (already stored as the author) and, with Users and roles, the role.

---

## Split `App()` into hooks and pages: **Planned**

**Goal.** `src/server/public/app.js` still holds a ~1,700-line `App()` with about 40 `useState` hooks and 50 handlers for every route. Components were already moved into one file each (commit `5a1fefd`); this is the second phase. `MODULARIZE EVERYTHING` in `TODO.md`.

**Why.** The owner must be able to read and own the frontend. A single huge component makes every HITL or UI change risky.

**Target structure** (inside `src/server/public`):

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
                           merge duplicates with lib/hitlProposal.js (decodePipelineField, toSnakeCase, ...)
components/graph/GraphView.js   wraps NeoVis; replaces the 4x duplicated renderer JSX in App
pages/
  WorkspaceLayout.js       graph | divider | side panel shell shared by all routes
  MainPage.js  HitlPage.js  SchemaPage.js  JobsPage.js  AdminPage.js
```

**Steps** (one commit each; verify after each):

1. `config/constants.js` and `lib/pipelineDraft.js` (pure moves; merge duplicate helpers with `lib/hitlProposal.js`).
2. `GraphView.js`, replacing the four renderer blocks.
3. Hooks, one per commit, `useGraph` first because almost everything depends on it. This is the only risky step: state shared inside `App` must be passed explicitly.
4. `WorkspaceLayout` and the pages; `App` becomes a route switch.
5. Replace the client-side parser `lib/hitlProposal.js` with the server's parsed `records` (review finding F), or do it with Move HITL proposals out of Chroma.

**Verification** (same method as the component split):

- ESLint `no-undef` / `no-unused-vars` with the React JSX rules (esbuild does not report missing imports).
- Render all routes headlessly (jsdom) with the old and new bundles and compare the HTML.
- Manual click-through: select and edit nodes on `/`, edit/approve/regenerate on `/hitl`, schema save, jobs, admin, divider resize.

**Open questions.**

- Per-component CSS files (LWC-style folders) or keep one `styles.css`? esbuild can bundle CSS imports.
- Keep the Jobs page? Its jobs need the server LLM, which is unavailable at work.

---

## Validate on one real groomed story: **Idea**

**Goal.** Prove the knowledge graph catches indirect dependencies the owner would miss, before investing in the larger product items.

**Plan from the v2 discussion.**

1. Pull Salesforce metadata for only the area one story touches (components, classes, flows, fields, page assignments) and build that technical slice deterministically with a small parser. Node names follow the schema's name prefixes (`withNamePrefix()`: `apex_account_helper`, label = the exact API name), and the parser's output goes through the normal proposal path (or `auto` mode), never straight to the store.
2. Add the functional knowledge for that area through ingest + HITL (MCP agent, nodes first).
3. Run the agent's impact analysis with and without the knowledge graph and compare what each catches. If the graph catches at least one missed indirect dependency, continue with the product items; if not, rethink before building more.

**Open question.** Timing: now with the current MCP tools (they already cover dependency walks: `explore_graph` with `direction`, `find_paths`), or after Full-text search.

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

**Goal.** Keep the MCP tools thin and put workflows into agent skills / prompt templates that call them: `seed-entities` (nodes only), `seed-relations` (relations between existing nodes), `impact-analysis` (dependency walk for a story), `rework-feedback` (pick up sent-back proposals, regenerate, resubmit), `ask`. Skills are cheap to change while the owner learns what he needs. A skill only suggests; enforcement stays in the tools (seeding modes, see Move HITL proposals out of Chroma). Lives in `skills/` (see Folder restructure).

**Open question.** Which agent hosts them (Agentforce, SASVA, Claude Code) and in what format each one loads skills.

---

## Sources as truth and provenance: **Idea**

From the v2 design ("sources as truth; graph is derived").

- Keep raw source notes append-only, as the source of truth.
- Link the source text to the nodes and relations it produced, for provenance ("why does this edge exist"). Shown on demand; not a second retrieval path at Ask time.
- Persist HITL decisions as a replayable override log, so a schema change means re-running the pipeline instead of losing curated data. Today a schema change keeps the data (types can be added; nodes keep removed types and are reported), and admin backup/restore covers disaster recovery.

**Dropped (owner, 2026-12-11).** "Start with vector RAG over documents, thumbs-up promotes facts into the graph" (`TODO.md`): MindMesh is hybrid GraphRAG, and answering from document chunks is what existing vector RAG tools do. Better entry-point retrieval is Full-text (BM25) search.

**Open questions.** Where sources come from (see OneNote below); how much of the replay idea is still needed now that backups and restore exist. Proposal-level provenance comes first, with Move HITL proposals out of Chroma.

---

## UI revamp: **Idea**

**Direction discussed.** Navigation rail (Review, Explore, Schema, Sources & Maintenance), entity search and scope filter on top. Two main views instead of a graph-plus-sidebar for everything:

- **Review**: table-first proposal review grouped by batch (approve, edit inline, merge into an existing node, reject, send back with notes, approve all clean), with an optional "show in graph" split for relation batches. Collapses to one column for live review next to VS Code.
- **Explore**: dependency-focused view (pick an entity such as Mobile Number; dependents grouped by relation type and layer, depth, scope filter), plus an **entity page** (description, grouped relations, backlinks, source excerpts, pending changes), wiki-style. A free force graph becomes a hairball past ~50 nodes, so it stays a secondary toggle.

**Open questions.** Framework: stay on Preact, or Lit / Angular / LWC open source (the owner prefers separated HTML/CSS/JS files as in LWC; Lit maps closely to LWC but keeps templates in the class). The October plan was a full Angular v2 rewrite; since then v1 was refactored and is owner-reviewed, so decide whether the revamp is a rewrite or an incremental change, after using the current UI more.

---

## Users and roles: **Idea**

**Direction from the v2 discussion.** Owner (ask, ingest, approve, edit, schema), contributor (ask and ingest; every ingest becomes a proposal; sees a pending marker on own submissions), agent (MCP; treated as a contributor, never owner, so agent writes always queue). Users in config with a role and a hashed password or token, one API middleware, no SSO or user-management UI; enforce at the API layer so MCP cannot bypass it. Record the proposer and role on every proposal.

Also closes architecture review bug 3: the write API has no auth and the server listens on all interfaces (the owner chose user management over a bind-address fix; a `127.0.0.1` bind option is a minutes-long stopgap if wanted earlier). The admin panel already has its own password (scrypt hash, sessions, lockout); reuse that code. Users owning several spaces belongs to Spaces.

---

## Folder restructure: **Planned**

**Goal.** Clearer structure, after Split `App()` and Move HITL proposals out of Chroma so files are not moved twice.

```text
core/       ingestion, rag, schema, proposals
adapters/   neo4j, chroma, embedding, llm
apps/api/   Express routes (split out of server.js)
apps/mcp/   MCP server
apps/cli/   commands only; smoke tests to tests/
apps/web/   frontend
prompts/  schema/  skills/  docs/
```

Do it with `git mv` on a branch, with no behavior change; run the tests before and after each move. Move the remaining assertions of `src/cli/testParser.js` into `test/` on the way (`TESTS` in `TODO.md`).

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

Deferred by the owner on 2026-12-11: a distant vision with many prerequisites (a proposal store, users and roles, a database and architecture design). Kept here so the thinking is not lost.

**What it is.** One MindMesh engine serving several disconnected projects or domains, each a space with its own knowledge. The long-term vision is an evolving knowledge-management engine, a product that does not exist in the market yet. Business units inside one project are not spaces: scope dimensions already separate them within one graph (UC, NC).

**Owner's notes (2026-12-11).**

- Different spaces could use different databases (LOS on a local Neo4j and Chroma, another project on remote ones). Per-space databases would complicate things, so the first version uses one shared set of databases for all spaces. The design must keep the stores pluggable for MindMesh as a whole (today: the `providerFactory.js` per store kind); per-space databases, if ever needed, are built separately.
- A SQL store (SQLite) holds the HITL proposals, and each proposal id is linked to the nodes and relations it created, for provenance (see Move HITL proposals out of Chroma).
- The schema and the customised prompts move into that SQL store too, customisable per space; the config may also be per space.
- Spaces imply user management: each user (today only the owner) has several spaces (see Users and roles).
- The whole database and architecture design needs to be thought through before building.

**Until then.** Nothing carries a space id; the proposal store and the other stores stay behind provider interfaces so a space dimension can be added later. The migration that adds it later is accepted.

---

## Open Risks

- **How Agentforce reaches the knowledge graph.** Agentforce for Developers in VS Code can use a local MCP server; an org-side Agentforce agent would need a hosted endpoint, which makes hosting a priority.
- **Hosting for the team (P2).** No local server is reachable inside the org network (port forwarding blocked); a VM accepting HTTP is possible but slow to get. The backend is already headless (HTTP API + MCP), so hosting is a deployment task plus Users and roles.
- **OneNote ingestion.** The bank tenant likely blocks Microsoft Graph app consent; the fallback is periodic export (PDF/Word) plus diff, handed to the MCP agent.

---

## Ideas Without A Plan Yet

- **LLM query rewriting for Ask follow-ups.** Removed as dead code. If wanted, do it agent-side for MCP, or as an optional server step when an LLM is configured.
- **Domain-neutral extraction prompt.** `prompts/extraction-system-custom.md` still has LOS wording outside the scope rules (examples, Salesforce wording). Move domain guidance into the schema (field and dimension descriptions, scope guidance, type name prefixes) so the prompt keeps only generic rules. Agreed direction on 2026-11-17; scope rules done on 2026-11-17 and type name prefixes on 2026-12-06. Also a prerequisite for Spaces (per-space prompts).
- **Open scope marker.** A per-dimension "others possible" flag (record token such as `bu:uc,more`), so a node known to be UC but maybe also NC still matches NC filters. Dropped on 2026-11-17 because an unscoped search covers it; build only if filtered searches keep missing such nodes.
- **Scope review job.** An on-demand job on `/jobs` listing scope curation work (for example nodes to extend when a new business unit is added), each row fixed by a direct reviewer edit. Deferred on 2026-11-17.
- **Source sentence per proposed record.** Shown next to the record in review. The owner judged name, type and description enough for now (more output tokens may hurt extraction); a later enhancement, or covered by Sources as truth.
- **Agentic Ask on the server.** Covered by MCP (owner, 2026-12-11): the agent plans its own retrieval with `search_context`, `explore_graph`, `find_paths` and read-only `query_cypher`. Only if a server LLM is ever used for Ask: parameterized Cypher templates over free-form Cypher, GraphRAG techniques (Microsoft GraphRAG, AgentiGraph; community summaries, local and global search).
- **Fact versioning: Deferred.** Past values queryable over time. Too complex for now; build only if needed.

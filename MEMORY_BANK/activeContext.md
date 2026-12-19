# Active Context

The current task only. Rewrite this file when a task starts and update it when the task ends. Durable facts belong in `README.md` (behavior), `codeMap.md` (code locations), or `core.md` (rules), not here.

## How To Use

At task start, replace "Current Task" with:

- Goal: one or two sentences.
- Plan: numbered steps.
- Files: the files expected to change.
- Done when: acceptance criteria and the checks to run.

At task end, record the outcome under "Last Completed", move unfinished items to "Open Follow-Ups", and update the README / codeMap / core if behavior, locations, or rules changed.

## Current Task

Approved by the owner 2026-12-20 (order as planned, strict, folder `src/core/contracts/`). Roadmap item: Backend TypeScript and store contracts.

- Goal: the whole backend (server, services, stores, MCP server, CLIs, tests) in TypeScript, run by Node's type stripping (no build step, no generated JS), checked by `tsc --noEmit`. Store contracts with declared capabilities, so a store without a feature hides it from MCP, API and UI. The frontend stays JavaScript (separate decision with the UI framework).
- Branch: `refactor/typescript`, one commit per step; merge after owner review.
- Plan:
  1. Tooling: dev dependencies `typescript`, `@types/node`, `@types/express`, `@types/multer` (zod, neo4j-driver, chromadb, @google/genai and the MCP SDK ship their own types). `tsconfig.json`: `noEmit`, `allowJs` (converted and unconverted files import each other during the move), `module`/`moduleResolution` `nodenext`, `erasableSyntaxOnly` (no enums, namespaces, parameter properties), `verbatimModuleSyntax` (`import type`), `allowImportingTsExtensions`, `strict: true` (owner 2026-12-20: start strict; loosen individual flags only if it becomes a nuisance). Scripts: `npm run typecheck`; `npm test` runs `test/*.test.{js,ts}`; the `kg:*` scripts and the MCP command keep their names.
  2. Contracts: `src/core/contracts/` with the contract types (`GraphStore`, `SearchStore` = today's vector store without proposals, `ProposalStore` = its HITL methods, `LlmProvider`, `EmbeddingProvider`) and the record types (node, relation, graph payload, proposal, scope); `scope.js` moves there as `scope.ts` (the scope-matching rules every store must follow). Adapters import only `core/contracts` and `shared`; `test/layers.test.js` tightened to say so. Chroma keeps implementing both search and proposals until the SQLite proposal store.
  3. LLM providers return raw text; core parses it with `parseGraphExtraction()` (parsing is domain logic). Behavior unchanged; tests cover web ingest, regenerate and the CLI.
  4. Capabilities: each store exposes `capabilities` (`cypher`, `semanticSearch`, `fullTextSearch`, `paths`, `relationSearch`, ...). `createMcpServer` registers only supported tools and builds its instructions from them; the API answers 501 for unsupported features and reports capabilities so the UI hides them (admin query console, Cypher tab). Test: a store without `cypher` hides `query_cypher`; the tool list is unchanged for Neo4j + Chroma.
  5. Lazy drivers: provider factories `import()` only the configured provider; `neo4j-driver`, `chromadb`, `@google/genai` move to `optionalDependencies`. `createMindMesh()` becomes async; every entry point and test awaits it. `clearChroma.js` goes through the vector store.
  6. Convert one area per commit, renaming with `git mv` so history follows: `shared`, `core/contracts`, adapters, core services, bootstrap, apps (api, mcp, cli), tests and test helpers. Types against the contracts; no behavior change.
  7. Docs: README (Provider Interfaces, commands, Node version requirement), codeMap, `docs/architecture.md`, CLAUDE.md (file extensions, typecheck), core.md (TypeScript rules), roadmap.
- Checks after every commit: `npm run typecheck`, `npm test`, `npm run kg:test-parser`, `npm run kg:web:build`, server and MCP start. At the end also a port-3100 server check and the live MCP smoke test.
- Done when: no `.js` left in `src/` outside `src/apps/web`, nor in `test/`; typecheck and all tests pass; adapters import nothing from core except `core/contracts`; the capability test passes; MCP tool list and API routes unchanged for Neo4j + Chroma; docs updated.
- Progress: step 1 (tooling) done: TypeScript 7.1 (native compiler), `@types/node` 24, `@types/express`, `@types/multer`; `tsconfig.json`; `npm run typecheck`; `npm test` runs `.ts` tests; the write-gate and layer tests scan `.ts` files. A throwaway probe confirmed: Node runs a `.ts` test importing `.ts` and `.js`; `tsc` reports possibly-null, implicit any, enum, a type import without `import type`, and a wrong type from an unconverted `.js` module (types are inferred from `.js` files).
- Decided (owner, 2026-12-20): Node runs the `.ts` files (type stripping) and `tsc --noEmit` only checks; `erasableSyntaxOnly` makes `tsc` reject the few constructs Node cannot strip (enums -> `as const` objects plus union types). Strict from the start. Steps 2-5 before the bulk conversion in step 6. Open: `"engines": { "node": ">=22.18" }` (needs the client VM's Node version; an older Node runs the esbuild single-file bundle).

## Last Completed (2026-12-19, branch `refactor/folder-restructure`, merged into `master`)

Folder restructure (roadmap Phase 1, step 1): moves only, no logic changes, one area per commit (`e099af9` plan, `9e06591` adapters, `470c8a4` core, `59200ae` apps, `8920504` smoke tests to `test/`, then docs). Layout: README Important Files; locations: codeMap; layer rule: core.md Working Conventions.

- `src/core` (engine: services, schema, prompts, ingestion, RAG, proposals, admin, jobs, config), `src/adapters` (`neo4j`, `chroma`, `llm`, `embedding`), `src/apps` (`api`, `mcp`, `cli`, `web`). `test/testParser.js` and `test/mcpSmokeTest.js` moved as they are; splitting them is in roadmap Modularize the backend.
- Runtime paths fixed: project root in `src/core/config.js` and `src/apps/cli/adminPassword.js`, the web folder in `src/apps/api/server.js`, the server path in the smoke test, the write-gate test's allowed files and skipped folder. `package.json` scripts, the esbuild entry and `.gitignore` (bundle path) updated.
- README MCP Server gained "Connecting an agent": agents start the server with `npm run --silent --prefix <repo> kg:mcp`, so their config names no file inside the repo. `--silent` is required (checked: without it the first stdout line is npm's banner, with it the first line is the JSON-RPC reply).
- Checks after every move commit: `npm test` 157 pass, `npm run kg:test-parser`, bundle build, both servers import. After the apps move: real web server on port 3100 (stopped) served every route and API checked with 200; frontend lint 0 messages; jsdom routes and two-tab check pass. After the test move: live `node test/mcpSmokeTest.js` passed with cleanup OK (counts unchanged: 0 nodes, 0 relations, 0 proposals).
- Bootstrap and shared (owner decision 2026-12-19, same branch): `src/core/mindmesh.js` moved to `src/bootstrap/createMindMesh.js`, so core imports no adapter; `src/shared/` holds generic helpers (`text.js` `toSnakeCase()`, which also replaced the two browser copies; `files.js` `writeFileAtomic()`; `process.js` `isMainModule()`). New `test/layers.test.js` (3 tests) enforces the allowed imports; four planted violations (core -> adapter, web -> core, shared -> core, API -> adapter) each failed it. `docs/architecture.md` holds the layer diagram and a file-level Mermaid import graph (parsed with `mermaid.parse`). Checks: `npm test` 160 pass, parser test, bundle, frontend lint, port-3100 server (routes 200, stopped), live MCP smoke test with cleanup.
- Older entries below name paths from before the restructure; git history (`git log --follow`) and the codeMap give the new locations.

## Last Completed (2026-12-19, `9198fc6`)

Safe schema file writes (roadmap Phase 0; architecture review finding E). Behavior: README Graph Schema (write paragraph) and API list; locations: codeMap Schema.

- `writeFileAtomic()` in `graphSchema.js`: temp file `.<name>.<pid>.<time>.tmp` in the same folder, fsync, rename; the rename is retried up to 5 times on `EPERM` / `EBUSY` / `EACCES`; on failure the temp file is removed and the target unchanged. Used by `saveEditableGraphSchema()` (editor, admin restore) and `mergeSchemaTypes()` (approval, which already re-read the file before merging). `.gitignore` ignores `schema/.*.tmp`.
- Stale-save check: `GET /api/schema` returns `contentHash` (16 hex chars of sha256 of the file text); `SchemaPanel` sends it back as `expectedHash`; a changed file gives 409 ("Click Reset ...") and nothing is written. The hash is required on `PUT /api/schema` (428 without it), and the editor disables Save with a message when the load had no hash; admin restore calls `saveEditableGraphSchema()` directly and overwrites. Owner's two-tab test first passed both saves because the port-3000 server predated the change and sent no hash, which the editor silently skipped; hence the required hash. A write from another process between the check and the rename is still possible (tiny window; the MCP process writes the schema only when approving).
- Checks: `npm test` 157 pass (new `test/schemaWrite.test.js`, 10 tests); mutations (no retry, temp file kept, no stale check, 409 turned into 400, plain write, no 428 check) each failed 1-3 tests; jsdom two tabs (A changes a prefix and saves, B is refused, prefix kept) and an old server without the hash (Save disabled, message); bundle; lint 0 messages; jsdom on /schema (port 3100, stopped): a save after the file changed shows the message and writes nothing, Reset then Save works.

## Last Completed (2026-12-19, `9198fc6`)

Sigma renderer removed; NeoVis is the only graph renderer (owner decision 2026-11-19). Behavior: README Runtime Stack and Web UI; locations: codeMap Web UI; core.md stack line.

- Deleted `components/graph/GraphPreview.js` and `GraphRendererToggle.js`; `app.js` lost the renderer state and the Sigma branch of its four graph blocks; `GraphPanelHeader` and `NeoVisGraphPreview` lost the toggle props; toggle styles removed; dependencies `sigma`, `@sigma/edge-curve`, `graphology`, `graphology-layout-force` uninstalled (`package-lock.json` is gitignored).
- Checks: bundle 3.36 MB -> 2.96 MB; `npm test` 147 pass; ESLint `no-undef` / `no-unused-vars` / JSX rules on the frontend: 0 messages (a probe file proved the setup reports errors); jsdom render of `/`, `/hitl`, `/schema`, `/jobs`, `/admin` on an in-memory server, port 3100 (stopped): all pass, no script errors, no toggle, NeoVis container on `/` and `/hitl`. jsdom does not run `type="module"` scripts, has no `fetch` and no canvas, so the check evaluates an IIFE build of the same entry with Node's `fetch` and a stub 2D context (the first run lacked `fetch`, so no data had loaded; rerun with data, still all pass). Owner click-through of `/` and `/hitl` pending.

## Last Completed (2026-12-12, `2cc5919`)

Identifying details removed from tracked files (owner decisions on the 2026-12-12 scan, items A1-A7 and B), plus project guidance from the schema. Behavior: README Graph Schema > Project guidance; locations: codeMap Schema and Ask; rule: core.md (tracked files never identify the organization, client, project or colleagues).

- Prompts are project-neutral; the schema's optional `projectGuidance` (list of lines) fills `{{PROJECT_GUIDANCE}}` under a PROJECT heading in the extraction and answer prompts (`formatProjectGuidance()`, `buildAnswerSystemPrompt()`), read from the schema file per call.
- Made-up field-service project everywhere else (example schema, README, comments, MCP descriptions, UI placeholders, CLI defaults, tests, memory bank, review): units roofing, electrical, plumbing, appliance, pest; module teams billing, dispatch, payments, warranty; booking_screen, permit_api, intake_screen, kiosk_screen, ledger_api, rules_api, atlas_api; people alice, bob. The names keep the alphabetical order of the old codes, because scope lists and several test expectations are sorted. Older entries below were rewritten with these names too.
- Removed: the hub provider's commented-out sample of real project records, the real hub URL (now `https://your-hub-proxy.example.com`), workplace wording (employer tool, event and client names); the roadmap idea "Domain-neutral extraction prompt" is done.
- Owner's local `schema/graphSchema.json` (gitignored): `projectGuidance` = the project line from the old prompts; backup before: `C:/Users/cnjv1/AppData/Local/Temp/claude/8932bff8dcf10202/e62ffda8-3381-43e3-a315-08c4100a2a02/scratchpad/graphSchema.before-projectGuidance.json`.
- Checks: `npm test` 147 pass (new `test/projectGuidance.test.js`, 5 tests; the scripted LLM now records answer requests); mutations (Ask ignoring the schema, empty guidance) fail 1-2 tests; parser test; bundle; real config renders PROJECT with the owner's project line and no placeholder left; scan of tracked files (except `TODO.md`) finds only false positives (pan/zoom, "chat workspace") and the platforms Salesforce / Agentforce, kept on purpose.

## Last Completed (2026-12-06, `f933854`)

Node type name prefixes. Owner decisions: per-type `namePrefix` in the schema, shown in the prompt, enforced; the unit/screen/field naming (`roofing_intake_mobile_number`) is guidance only. Behavior: README Graph Schema > Node name prefixes; locations: codeMap Schema; rule: core.md (ids).

- Why: snake_case turns Apex `AccountHelper`, Aura `AccountHelper` and LWC `accountHelper` into one name, and Salesforce keeps API names unique only per metadata type.
- Check only for nodes not in the graph (`resolveGraphPayload()`), so a prefix added later never blocks existing nodes; direct `/hitl` edits now resolve against the graph in `proposalIfSchemaInvalid()`. A blank form name is derived with the prefix (server and form placeholder). Both schema normalizers (server and editor) used to drop unknown type keys; they keep `namePrefix` now.
- Owner's local `schema/graphSchema.json` (gitignored): prefixes apex_, aura_, lwc_, flow_, pb_, obj_ (`sf_custom_object` and `master_configuration`), cmdt_, cset_, label_; scope guidance technical line rewritten, field line added (same two lines in `graphSchema.example.json`). Backup before the change: `C:/Users/cnjv1/AppData/Local/Temp/claude/8932bff8dcf10202/e62ffda8-3381-43e3-a315-08c4100a2a02/scratchpad/graphSchema.before-prefix.json`.
- Checks: `npm test` 142 pass (new `test/namePrefix.test.js`, 11 tests; `scopeOff.test.js` assertion narrowed to the scope guidance line, since the new prompt rule also says "name prefix"); mutations (no violation, existing nodes checked, direct edits graph-blind, no derived prefix, editor dropping prefixes) each failed 1-3 tests; parser test; bundle; lint (only the old `cleanField`). jsdom UI check on an in-memory server, port 3100: 8/8 (prefix column for node types only, filled from the file; form placeholder `account_helper` -> `apex_account_helper` once the type is chosen; title hint; no script errors).
- Live LLM check (2026-12-06, real stores, hitl mode): 9/9. Apex and Aura `ZztestLeadHelper` became `apex_zztest_lead_helper` / `aura_zztest_lead_helper` with the API name as label, the field `roofing_intake_mobile_number`, no `namePrefix` violation; proposal rejected, counts unchanged.

## Last Completed (2026-11-19)

HITL and admin follow-ups. Owner decisions: Sigma is no longer maintained (roadmap: Remove the Sigma renderer); the NeoVis tooltip is enough for scope; the relation scope field stays hidden while relation scope is off; backups need the schema, and version 1 files are not restorable. Behavior: README Admin Panel and Web UI (HITL workspace); locations: codeMap Admin Panel, HITL Review, Graph Identity.

- Bug: on `/hitl` the edit dialogs never showed the scope field, because the UI learns the scope switches only from graph responses and the HITL preview endpoints did not send `scopeSettings`. They do now (`withGraphSchema()` in `server.js`).
- HITL proposal rows: click highlights the item and moves the camera to it (nodes no longer pass `skipCamera`); double click opens the graph's edit dialog (`openHitlProposalRecord()` -> `handleHitlOpenItem()`).
- Backup `version: 2` with `schema`. Restore: `POST /api/admin/restore` (password + `DELETE`, audited) -> `AdminService.restore()`: `validateBackup()` checks the whole file before anything changes, then wipe all, write the schema, `GraphWriteService.restoreGraph()` (one Neo4j transaction, fields and timestamps as backed up, vectors from what Neo4j stored), `HitlService.importProposals()` (ids, authors, notes and regeneration history kept; counts recomputed). Danger zone card with a file picker and a summary. `restoreGraph` is in the write-gate list.
- Checks: `npm test` 131 pass (new: scope settings on all three HITL previews, failing without the fix; backup schema; restore round trip with scopes, timestamps, vectors in sync, proposal fields and audit; password and word; six bad files refused with nothing changed). Bundle builds; lint clean apart from the old `_ids`. jsdom UI check against an in-memory test server on port 3100 (Neo4j and Chroma were not running): 16/16 (card title, click marks the card without a dialog, double click opens the node dialog with the scope field and the stored `roofing` selected, relation dialog without scope, admin login, backup v2 with schema, version 1 file refused in the UI, summary, restore runs and reports, no script errors). Server stopped and its temp folder removed.
- Live (real Neo4j + Chroma, stores empty before and after, throwaway `zztest_*` data, schema file byte-identical afterwards): 24 checks. Backup v2; changes after the backup; a bad file refused with nothing changed; the admin route on port 3100 (throwaway password hash in memory only) restored 3 nodes, 2 relations, 1 proposal and the schema, replacing 4 nodes, 1 relation, 1 proposal; Neo4j graph identical to the backup (fields, scope lists, timestamps); vectors in sync; scoped vector search per `bu`; relation vectors; proposal id, author, scope, notes and text kept, counts recomputed, searchable by meaning, scope filter; a relation without an endpoint makes `Neo4jGraphStore.restoreGraph()` fail with 409 and leave the graph empty; audit entry without the password (the run added login/restore entries to the real `logs/admin-audit.log`).

## Last Completed (2026-11-17)

Scope dimensions, plus scope guidance moved into the schema. Owner decisions: named dimensions declared in the schema (example schema: `bu` roofing, electrical, plumbing, appliance, pest; `module` warranty, billing, dispatch, payments); no `common` (a shared item lists its units; blank = not stated); no rules between dimensions (a module-only node is valid); filtering per dimension (the value, or no value stated); the picker or the agent's `scope` chooses the filter, blank = unscoped search; no open/"more" marker and no scope review job (roadmap ideas); node scopes on, relation scopes off. Behavior: README Graph Schema > Scope; locations: codeMap Scope; rule: core.md.

- Storage: Neo4j keeps one `scope` list of `dimension:value` strings; Chroma flags `scope:<dim>:<value>` plus `scoped:<dim>` for every declared dimension; Ask's pending-proposal filter checks the stored ingest scope text after the query. Records: `bu:electrical,roofing;module:warranty`. A payload apply replaces only the dimensions a record states.
- MCP `scope` is an object with one string per dimension (ingest tools require every dimension, `""` = none); `get_schema` returns `scopeDimensions`; the smoke test builds a blank scope object from the tool schema.
- UI: one select per dimension (new session key, so old single values are not reused), form toggle rows per dimension, chips per dimension, checklist text.
- Scope guidance: the prompt file keeps only generic SCOPE RULES; the project rules (unit prefix naming, shared technical artefacts, module items, relation scope) are `guidance` lines on the schema's `scope` descriptors, rendered into `{{SCOPE_GUIDANCE}}` by `formatScopeGuidance()` for the kinds switched on.
- The owner's local `schema/graphSchema.json` got the dimension descriptors and the `guidance` lines on both `scope` fields. Only the two `scope` descriptors changed; the rest was rewritten with the same content.
- Checks: `npm test` 127 pass (`test/scope.test.js` rewritten; switch-off tests moved to dimensions and check that guidance follows the switches); mutation checks (merge replacing every dimension; an unstated dimension not matching) failed 2 and 5 tests; `kg:test-parser`; bundle builds; lint clean apart from the two old findings.
- Live (real Neo4j + Chroma + hub LLM, throwaway `zztest_*`, stores empty before and after, 0 nodes / 0 relations / 0 proposals): 33 service checks (Neo4j entries, Chroma flags, Cypher and Chroma filters per dimension, expansion, Cypher per-dimension merge and blank-keeps, stale flags on edit, change and out-of-scope signals, proposal list and Ask pending filters, MCP scope object and required dimensions, schema guidance in the prompt and relation guidance left out, `get_schema` dimensions); a real LLM extraction with scope `bu:electrical` produced `electrical_`-prefixed `bu:electrical` nodes, an Warranty-owned item as `bu:electrical,roofing;module:warranty` without prefix, and the link to a Roofing node flagged. MCP smoke test passed (it cleans up). jsdom UI check on port 3100, 12 checks (two pickers with the right options, session state, Ask sends `bu:roofing;module:warranty`, clearing one dimension, node form toggle rows, no script errors; Ask and Ingest intercepted, nothing written).

## Last Completed (2026-10-23, afternoon)

Scope follow-up, owner decisions after the live run: (1) the ingest scope frames the reasoning and no longer filters the ingest context (filtering made the LLM guess the names of other units' nodes); records touching existing nodes scoped outside the ingest scope get an `AMBIGUITY:` signal. (2) Config switches `scope.nodes` and `scope.relations` (both off when not set; `config.example.json` turns nodes on), implemented now instead of a roadmap item; relation scope is therefore off. Behavior: README Graph Schema > Scope; locations: codeMap Scope.

- Also fixed: `runIngest` in `app.js` lacked `workspaceScope` in its dependencies, so Ingest could send a stale scope after the picker changed (bug from `4b601d5`; the UI check reproduced it with the old list). Proposal text is rewritten when a switched-off scope was dropped, so the HITL view never shows it.
- Checks: `npm test` 124 pass (new `test/scopeRelationsOff.test.js`, `test/scopeOff.test.js`; mutation checks on the out-of-scope flag and the prompt sections failed tests as expected); `kg:test-parser`; build; lint (only the two old findings). Live, real stores + hub LLM: 26 store checks (both scopes on); ingests with relations off gave no relation scopes; an electrical ingest naming "the Pest Intake screen" linked to the real `roofing_intake_screen` (no invented edit) and the relation was flagged; electrical and roofing Intake texts each reused their own unit's screen with both visible; MCP tools offer `scope` only where switched on; jsdom UI check 17/17 (picker, chips, no relation scope field, Ingest sends the changed scope). Stores empty before and after.

Earlier the same day:


Scope (business units), pushed as `4b601d5`, plus a fix from the live run (below). Owner decisions: values `roofing, electrical, plumbing, appliance, pest, common` from the schema; blank = not curated and matches every filter; filter `roofing` matches `roofing`, `common`, unscoped; filter `common` matches `common`, unscoped; BU concepts get a name prefix (`roofing_intake_screen`), shared technical nodes keep API names; scope column before `metadata`, no backward compatibility; blank update keeps, filled replaces, a change of an existing non-empty node scope is flagged `AMBIGUITY:`; relation scope supported but the prompt keeps it empty; MCP ingest tools require `scope` and tell the agent to ask; one Scope picker for Ask and Ingest. Behavior: README Graph Schema > Scope; locations: codeMap Scope; rule: core.md.

- Also: `--scope` for `kg:ingest` / `kg:ask`; HITL card and detail show the ingest scope; Review checklist in the HITL detail; HITL preview keeps the stored scope for blank-scope records; `list_proposals` scope filter; `get_schema` returns `scopeValues`.
- The owner's local `schema/graphSchema.json` got the two `scope` descriptors (backup of the old file in that session's scratchpad).
- Checks: `npm test` 109 pass (new `test/scope.test.js`, 16 tests; a deliberately broken filter rule failed 6 of them); existing tests and `kg:test-parser` fixtures moved to the new column count; bundle builds; lint clean except the two old findings (`cleanField` in graphPayload.js, `_ids` in adminRoutes.js). Not run at first: the real stores were down.

Live run (2026-10-23, real Neo4j + Chroma + hub LLM, stores empty before and after):

- Service-level script, 26 checks: Neo4j list property (absent when unscoped), Chroma flags, text/semantic/relation search per scope, `$and` with type, explore, search_context, the `query_cypher` example, 400s, proposal scope + pending filter, approve, blank keeps, auto-mode scope change to review then approve, scope violations, preview, direct clear, relation re-id, fresh reindex, regeneration scope.
- Bug found and fixed: Chroma's upsert merges metadata, so a removed value's `scope_<value>` flag stayed true (a node moved roofing -> electrical still matched roofing). `upsertGraphIndex` now sets stale flags to false; the test fake merges like Chroma; regression test added (fails without the fix).
- Real LLM ingests: same text with scope electrical / roofing reused `electrical_intake_screen` / `roofing_intake_screen` (context excluded the other unit); BU concepts got the prefix and scope, shared components stayed unscoped; "shared by every unit" became `common`. The LLM set redundant relation scopes, so the prompt rule and the relation `scope` field guidance were tightened (re-run: empty). Ask per scope answered from the right unit.
- MCP: smoke test passed; scoped stdio session (required `scope`, ask-the-user text, bad value refused, filters, query_cypher, list/get/regenerate with scope).
- UI in jsdom on port 3100, 15 checks: picker (None + 6), session memory, Ask sends scope, form chips and the common rule, HITL card tag, ingest scope, checklist, row chips, no script errors.

Before that (2026-10-12), the admin panel (`/admin`), committed as `d200f9b` and `6745324`. Owner decisions: all suggested extras; reachable from any machine with the password; password set by `npm run kg:admin:password`, stored only as a scrypt hash in local `config.json`.

- Backend: `src/admin/` (`adminService.js`, `adminAuth.js`, `auditLog.js`), `src/server/adminRoutes.js`, `src/cli/adminPassword.js`. Maintenance writes go through `GraphWriteService` (`wipeGraph`, `clearGraphVectors`, `reindexVectors`, `repairVectorIndex`) and `HitlService` (proposal export, clear); `kg:reindex-vectors` now uses `GraphWriteService.reindexVectors()` and no longer needs a write-gate exception. New store methods: `deleteAllKnowledge`, `listIds`, `getDatabaseInfo` (Neo4j); `deleteCollections`, `clearHitlCollection`, `listCollectionsWithCounts`, `listIndexIds`, `queryCollections` (Chroma).
- Frontend: `components/admin/` (Overview, Maintenance, Query console, Danger zone, Audit log), `/admin` link in the route switcher.
- `config.example.json`: `admin.passwordHash`, `admin.sessionMinutes`. Docs: README Admin Panel; core.md maintenance exception to the HITL write rule.
- Simplified after a self-review (same day): Reindex and Repair need only the session (wipes keep password + `DELETE`); filtered proposal cleanup removed; the password CLI keeps spaces in `--stdin` passwords and the config file's indentation.
- Checks: `npm test` with `test/admin.test.js` (19 tests); bundle builds; lint clean; headless UI check in jsdom against the real stores on port 3100 (17 checks, nothing destructive pressed); the consistency check and repair were also run live (they found and removed an orphan throwaway vector). Both stores ended empty, as they were before. The live run of wipe/reindex was blocked by the permission classifier and not run; those paths are covered only by the in-memory tests.

Before that, the MCP tool set (a former roadmap item), pushed as `68b4b86`:

- 16 tools by default: graph reads `search_context`, `search_nodes`, `search_relations`, `get_node`, `explore_graph`, `find_paths`, `query_cypher`, `get_schema`; proposal reads `search_proposals`, `list_proposals`, `get_proposal`; proposing `get_ingest_prompt` (with `retrievalQuality`), `submit_ingest`, `get_regenerate_prompt`, `submit_regeneration`, `save_reviewer_notes`. `approve_proposal` / `reject_proposal` only with `mcp.allowReviewDecisions` (new key in `config.example.json`). Old tools `ask`, `ingest-context`, `apply-ingestion`, `regenerate-context`, `apply-regeneration` removed.
- `src/graph/graphReadService.js`; store reads `getNodesByIds`, `getRelationsByIds`, `countByType`, `findPaths`, `runReadOnlyQuery` (EXPLAIN query type must be `r`, read transaction, 10 s timeout, row cap, LOAD CSV / dbms / apoc / most SHOW refused); breadth-first `expandFromNodes` with direction/type filters (review D); `type` / `relation` indexes (review C).
- Bug fixed: since P1 step 4, MCP `submit` logged to stdout and corrupted the stdio protocol (the pushed code has it). `main()` now sends console output to stderr; the smoke test fails on any non-protocol stdout line.
- Checks: `npm test` 74 pass; lint clean (except the generated bundle); MCP smoke test passes; live checks against the real stores (15 read-tool checks, 36 step 2-5 checks incl. eight refused write/admin queries); an end-to-end agent session over real stdio (15 checks). Stores and the schema file restored every time.

Before that, P1 steps 1-4 of the architecture review (commits `ecdef05`, `2240fe4`, `994fe67`, `db44d42`, `e6d505c`; pushed):

- Composition root `src/mindmesh.js` (`createMindMesh`); `createApp(services)` / `createMcpServer(services)` build without listening or connecting.
- `npm test`: 48 characterization tests (`node:test`) for the web API and MCP tools over in-memory stores; checked by deliberately breaking the auto-mode delete rule and the endpoint check (both caught on web and MCP).
- `GraphWriteService` is the only caller of store write methods (enforced by `test/writeGate.test.js`); direct reviewer edits now report vector sync failures as `VECTOR_SYNC_FAILED`.
- `HitlService` owns proposals and direct reviewer edits; `server.js` is HTTP only; `IngestionService` keeps context, prompt, LLM, and `prepareExtraction()`.
- Intended behavior changes: MCP `apply-ingestion` reconciles with pending proposals like web ingest; proposal responses also carry `records`.
- Checks after each step: `npm test`, `kg:test-parser`, lint, MCP smoke test, and live throwaway round trips on port 3100 (direct edits; propose + approve) with both stores restored.

Earlier (2026-10-11, pushed): review bugs 1, 2, 5, 6, the Neo4j 5.23+ cleanup, the cleanups (untracked config files and bundle, safe config placeholders). Details are in the git log and the review file.

## Open Follow-Ups

- Git history (41 pushed commits) still holds the removed details; truly removing them needs a history rewrite and force push (owner decision). `TODO.md` (owner's) still has 4 matching lines.
- Vectors written before a scope dimension was declared have no `scoped:<dim>` flag; reindex after adding a dimension or restoring old data.
- Scope retrofit (owner): admin backup -> settle pending proposals -> wipe -> re-ingest per area with the scope pickers or MCP `scope`.
- Click a HITL card in a real browser to see the camera move (jsdom cannot show it).
- Backups taken before 2026-11-19 are version 1 (no schema) and cannot be restored; download a new one.
- The HITL list has no scope filter in the UI (the API and MCP have one).
- Admin panel: sessions are in memory (a restart logs out). Over plain HTTP the password travels unencrypted; HTTPS or a trusted network is needed for use from other machines. Run wipe and reindex once live on throwaway data when convenient.
- After pulling on the other machine, restart the MCP server in the agent's IDE so the agent sees the new tools; agent setups or saved prompts naming the old tools need the new names.
- The client-side parser `lib/hitlProposal.js` can now be replaced by the server's `records` (review finding F; roadmap: Split `App()`).
- `test/testParser.js` still holds many assertions in one script; split it into `test/*.test.js` (roadmap Modularize the backend).
- If a relation references a node that exists only in another pending proposal, with no node record in its own payload, approval fails until that other proposal is approved (no ordering across proposals).
- The HITL preview does not show `relationEndpoint` violations; they appear as the `AMBIGUITY:` signal on the card and as the approve error.
- `NODE_UPDATE` for a node that does not exist still creates it (operations as enforced checks is still open).
- Change the Neo4j password that was exposed in public commit `8ab0051`.
- The `auto`-mode branch of the MCP smoke-test cleanup is untested (only `hitl` mode was run).
- Longer-term work lives in `MEMORY_BANK/roadmap.md`.

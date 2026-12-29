# MindMesh Code Map

Where things live in the code. One entry per recurring pathway: entry points, call chain, and the files to touch. For what the code does and why, follow the README section named in each entry; do not duplicate behavior here.

## Composition Root and Tests

- `src/bootstrap/createMindMesh.ts` (composition root): `createMindMesh(config, overrides)` (async) creates the configured adapters (`src/adapters/*/providerFactory.ts`), creates the app data store (override `appDataStore`), one `ProposalStorage` over it and the vector store, and one `GraphSearch` over the graph and vector stores (`services.graphSearch`), builds `GraphReadService`, `GraphWriteService`, `IngestionService`, `HitlService`, `HybridRagService`, `KgJobsService` once and passes the stores into them; `close()` closes the graph and app data stores. Core never imports adapters (`test/layers.test.ts`; diagram in `docs/architecture.md`). Used by `src/apps/api/server.ts` (`createApp(services)`), `src/apps/mcp/server.ts` (`createMcpServer(services)`, `withLlm: false`), and the ingest/ask/reindex CLIs. `isMainModule()` (`src/shared/process.ts`) starts a module only when run directly.
- Contracts: `src/core/contracts/` (`stores.ts` `GraphStore` / `SearchStore` (= `VectorStore`; graph index and proposal index), `appData.ts` `AppDataStore` / `ProposalRepository`, `providers.ts` `LlmProvider` / `EmbeddingProvider`, `records.ts` node, relation, payload and proposal types, `scope.ts` scope rules, `searchTexts.ts` what a graph store indexes by words). Every adapter class and the in-memory graph store declare `implements`; `test/contracts.typecheck.ts` (compile time only) also checks that each fits its contract, signatures included.
- Capabilities: stores declare optional features in `capabilities` (`GraphStoreCapabilities`, `SearchStoreCapabilities` in `stores.ts`); `src/core/capabilities.ts` `storeCapabilities()` (declared and methods present) and `requireCapability()` (501). Used by `createMindMesh()` (`services.capabilities`), `GraphReadService` (`findPaths`, `queryCypher`), `AdminService` (`overview`, `vectorMatch`), `createMcpServer()` (registers `find_paths`, `query_cypher` and builds the instructions' tool list), and the admin UI (`AdminQueryConsole`, `AdminOverview` read `overview.capabilities`). Tests: `test/capabilities.test.ts`.
- Generic helpers: `src/shared/` (`text.ts` `toSnakeCase()`, also used by the browser bundle, and `previewText()`; `searchWords.ts` `searchTokens()` / `searchWords()`, see Search; `files.ts` `writeFileAtomic()`; `process.ts` `isMainModule()`; `modules.ts` `importOptional()`; `httpError.ts` `httpError()`, an error with the HTTP status the API answers with). No imports from the project.
- Tests: `test/*.test.ts` (`npm test`). `test/helpers/testServices.ts` builds services over `test/helpers/memoryStores.ts` (`MemoryGraphStore`: the real `SqliteGraphStore` on `:memory:` with `seed()`, `reset()` and a clock; real `ChromaVectorStore` on a fake Chroma client with `failNext()`), the real `SqliteAppDataStore` on `:memory:` (`reset()` empties it), a scripted LLM, and a temp schema. `test/helpers/fakeServices.ts` builds single services over hand-written fake stores (`ingestionWith()`, `hitlFor()`, `asTextLlm()`, `createServicePrompts()`, `memoryProposals()` (SQLite `:memory:` over `quietProposalIndex()`)), for tests of one service path. Both load the repository's `prompts/` files (`TEST_PROMPT_PATHS`), never the local `config.json`. `test/writeGate.test.ts` enforces both write gates (graph and proposals).

## Ingestion

README: Graph Extraction Contract, Ingestion Context Flow.

Entry points: `src/apps/cli/ingest.ts`, `POST /api/ingest` in `src/apps/api/server.ts` (text and PDF/DOCX/DOC uploads through `src/apps/api/uploads.ts`: `ingestUpload` (multer limits and file filter), `buildIngestText()`; `extractUploadedText()` loads `pdf-parse` / `mammoth` / `word-extractor` on first use; test `test/webUpload.test.ts`), MCP `get_ingest_prompt` + `submit_ingest` in `src/apps/mcp/tools/ingestTools.ts`. CLI input for ingest and ask (`--file`, text arguments, `--interactive`, `--scope`, `--provider`): `src/apps/cli/readInput.ts`. `word-extractor` has no published types; `src/apps/api/word-extractor.d.ts` declares the one call. Tests: `test/webIngest.test.ts`, `test/contextFallback.test.ts` (`ingestion.contextTopK` / `contextDepth` fall back to `rag.topK` / `rag.depth`), `test/noLlm.test.ts` (extraction, Ask and jobs answer 501 without an LLM provider), `test/ingestion.test.ts` (prompt, graph and pending-proposal context, HITL mode, reconcile with pending proposals, debug log on failure), `test/autoMode.test.ts` (what forces review).

```text
HitlService.ingestText()                           src/core/proposals/hitlService.ts
  -> IngestionService.ingestText({ submit })       src/core/ingestion/ingestionService.ts
       -> retrieveExistingContext()                GraphSearch.searchNodes() (see Search) + GraphStore.expandFromNodes()
            -> retrievePendingHitlContext()        ProposalStorage.search() + recent listNotes(), parsed as unverified context
       -> buildExtractionPrompt()                  src/core/prompts/promptRegistry.ts
       -> extractGraphWithRawResponse()            extractGraph() (src/core/llm/llmRequests.ts): LlmProvider.generateText()
                                                   (src/adapters/llm/*Provider.js), then parseGraphExtraction()
       -> prepareExtraction()                      reconcileExtractionWithPendingHitl() + normalizeGraphPayload()
                                                   + resolveGraphPayload() (src/core/ingestion/graphResolution.ts)
  -> HitlService.submit()                          reviewReasons() gate
       -> storeProposal()                          ProposalStorage.create()
          or GraphWriteService.applyPayload()      src/core/graph/graphWriteService.ts: resolveGraphPayload() again,
                                                   GraphStore.applyGraph() (one transaction), vector sync;
                                                   a sync failure is vectorSyncError() (503 VECTOR_SYNC_FAILED, expose)
MCP submit_ingest -> HitlService.submitRecords() -> prepareExtraction() -> submit()
```

Also: `src/core/ingestion/reviewSignals.ts` (signal counts, `reviewReasons()`), `src/core/ingestion/recordSyntax.ts` (the pipe record syntax: `extractCustomGraph()` / `parseGraphExtraction()` read it, `formatGraphRecords()` writes the stored proposal text), `src/core/ingestion/graphPayload.ts` (record types and `normalizeGraphPayload()`), `src/core/rag/graphContext.ts::formatExtractionGraphContext()`, `prompts/extraction-system-custom.md`. Tests: `test/recordSyntax.test.ts` (pipe records, escapes, block markers), `test/graphPayload.test.ts` (normalization), `test/graphResolution.test.ts` (checks against the graph).

## HITL Review

README: Web UI (HITL workspace), Proposal Storage.

Entry points: `/hitl` UI, `/api/hitl/*` in `src/apps/api/hitlRoutes.ts` and `/api/nodes|relations` in `src/apps/api/graphRoutes.ts` (HTTP only); logic in `src/core/proposals/hitlService.ts`, with plain helpers beside it: `proposalViews.ts` (list items and summaries, `matchesProposalFilter()`, `changesTouchingNode()`, `nodeFields()` / `relationFields()`), `proposalPreview.ts` (`mergeHitlPayloadIntoGraph()`, `buildTriplets()`), `manualRecords.ts` (form fields -> records: `normalizeManualNode()` / `normalizeManualRelation()`, `requireString()`).

```text
GET /api/hitl/notes, /api/hitl/notes/:id           HitlService.listProposals() / getProposal() + noteDetail() (pipe text + records)
GET|POST /api/hitl/notes/:id/graph, /api/hitl/graph
  -> HitlService.previewProposal() / previewAll()  mergeHitlPayloadIntoGraph(): pendingHitl, pendingOperation, approved snapshot
POST /api/hitl/notes/:id/approve                   HitlService.approve(): buildApprovalSchema() + normalizeGraphPayload()
  -> GraphWriteService.applyPayload(), then mergeSchemaTypes() and ProposalStorage.delete()
DELETE /api/hitl/notes/:id                         HitlService.reject()
/api/nodes, /api/relations (main page)             HitlService.propose*() -> proposeRecords() (formatGraphRecords + graph check)
/api/hitl/nodes, /api/hitl/relations               HitlService.editNode() / editRelation() / delete*(): GraphWriteService.write*/delete*,
                                                   or a proposal on schema violation (proposalIfSchemaInvalid())
```

Frontend:

- `components/hitl/HitlReviewPanel.js`: list, filters, card counts, detail, reviewer notes, approve/reject/regenerate.
- `components/hitl/HitlProposalSummary.js`: Create/Update/Delete tree, Current vs Proposed. Row click -> `onRowFocus` -> `focusHitlProposalRecord()` in `app.js` (highlight + camera); double click -> `onRowOpen` -> `openHitlProposalRecord()` -> `handleHitlOpenItem()` (the graph's edit dialog).
- `lib/hitlProposal.js`: client-side proposal parser and counts. Keep it consistent with `src/core/ingestion/recordSyntax.ts` (the server now also returns `records`, so this parser can be retired).
- Draft editing of proposal text from graph/detail edits: pipeline helpers in `src/apps/web/app.js`.

## Proposal Storage (App Data Store)

README: Proposal Storage, Configuration (`appData`).

```text
HitlService / IngestionService / HybridRagService / AdminService / MCP resources
  -> ProposalStorage                               src/core/proposals/proposalStorage.ts (the one gate for proposals)
       create() / update() / delete() / clear()    AppDataStore.proposals first, then the proposal index; index failure ->
                                                   syncIndexOrWarn(): stderr warning, receipt.indexWarning (never an error);
                                                   update() of a proposal no longer pending -> proposalNotPendingError() (409)
       importMany()                                admin restore: proposals.createMany() (one transaction), indexInBatches()
       get() / list() / listNotes()                AppDataStore.proposals
       search(query, topK, { scope })              proposals.textSearch() + SearchStore.queryProposalIndex() (4 x candidates
                                                   ids each) -> proposals.getMany() -> mergeRankings(); index ids
                                                   with no row deleted from the index; pending only, matchesScope()
       clearIndex() / rebuildIndex({ fresh })      admin wipe of vectors (proposalIndexError(), 503) / admin reindex and
                                                   kg:reindex-vectors (batches of 100)
       document text                               proposalDocument() in src/core/proposals/proposalDocument.ts
  -> createAppDataStore(config, { baseDir })       src/adapters/sqlite/providerFactory.ts (relative path against PROJECT_ROOT)
  -> SqliteAppDataStore                            src/adapters/sqlite/sqliteAppDataStore.ts
       openDatabase()                              src/adapters/sqlite/database.ts (busy timeout, WAL, foreign keys, migrate on
                                                   open; stderr line on a new file); inTransaction() (BEGIN IMMEDIATE)
       migrate(db, MIGRATIONS)                     src/adapters/sqlite/migrations.ts (PRAGMA user_version)
       SqliteProposals                             src/adapters/sqlite/proposals.ts (proposals table, row <-> Proposal;
                                                   update() is UPDATE ... WHERE status = 'pending';
                                                   textSearch() over the FTS5 table proposal_words)
       WordIndex                                   src/adapters/sqlite/wordIndex.ts (one FTS5 table: written with the row,
                                                   refresh() at start, WORDS_VERSION; also used by the SQLite graph store)
  -> ChromaVectorStore upsert/delete/query/clearProposalIndex()   the proposalCollection (default kg_proposals)
```

- A new area (users, spaces): a file beside `proposals.ts`, a new step at the end of `MIGRATIONS`, a member on `AppDataStore` (`src/core/contracts/appData.ts`).
- Tests: `test/appDataStore.test.ts` (the SQLite store and migrations), `test/proposalStorage.test.ts` (the gate over SQLite and the Chroma index), `test/writeGate.test.ts`.

## HITL Regeneration

README: HITL Regeneration.

```text
Web:  POST /api/hitl/notes/:id/regenerate  -> HitlService.regenerate()
      PUT  /api/hitl/notes/:id/reviewer-notes -> HitlService.saveReviewerNotes()
MCP:  get_regenerate_prompt / submit_regeneration in src/apps/mcp/tools/ingestTools.ts
Both: IngestionService.buildHitlRegenerationPrompt() -> retrieveExistingContext({ excludeNoteIds })
      HitlService.storeRegeneration() -> prepareExtraction() -> ProposalStorage.update()
Prompt section: formatReviewerRevision() in src/core/prompts/promptRegistry.ts
Short refs: HitlService.resolveRef(); UI hitlShortRef() in lib/hitlProposal.js
```

## Ask / RAG

README: RAG Flow.

Entry points: `src/apps/cli/ask.ts`, `POST /api/ask`, MCP `search_context` (retrieval only).

```text
HybridRagService.answer()                          src/core/rag/hybridRagService.ts
  -> retrieveContext()                             all retrieval; MCP search_context calls it directly, no LLM
  -> GraphSearch.searchNodes() (see Search) -> GraphStore.expandFromNodes()
  -> optional ProposalStorage.search(query, topK, { scope }) for unverified context
  -> formatGraphContext()                          src/core/rag/graphContext.ts
  -> generateAnswer() (src/core/llm/llmRequests.ts) system prompt: buildAnswerSystemPrompt() (promptRegistry.ts),
                                                   project guidance from the schema file per question
```

Prompts: `prompts/answer-system.md`, `prompts/context-format.md`. Test: `test/askHistory.test.ts` (chat history in search and answer).

## Search

README: Search, Configuration (`search`).

```text
HybridRagService.retrieveContext(), IngestionService.retrieveExistingContext(), GraphReadService.searchNodes()/searchRelations()
  -> GraphSearch                                   src/core/search/graphSearch.ts (settings: searchSettings.ts, config `search`:
                                                   defaults, checks, the switches bm25 / vector)
       searchWords(query)                          src/shared/searchWords.ts
       GraphStore.textSearchNodes/Relations()      by words: src/adapters/neo4j/neo4jGraphStore.ts (textQueries(), 400 words each,
                                                   scores added up; indexes knowledge_node_text, relates_to_text), or
                                                   src/adapters/sqlite/sqliteGraphStore.ts (FTS5 tables node_words, relation_words)
       SearchStore.queryNodes/queryRelations()     by meaning: src/adapters/chroma/chromaVectorStore.ts
       mergeRankings()                             src/core/search/rankFusion.ts (first hits, found by both, then bm25Share)
Proposals: ProposalStorage.search() (see Proposal Storage), same helpers and settings
```

- Switches: `createVectorStore()` returns `NoVectorStore` (`src/adapters/chroma/noVectorStore.ts`) for `search.vector: false`, capability `vectorSearch` guards `AdminService` and the admin UI; `createAppDataStore()` and `createGraphStore()` (SQLite) pass `textSearch: false` for `search.bm25: false`; MCP texts through `searchedBy()` (`toolSupport.ts`) and `serverInstructions()`. Test: `test/searchSwitches.test.ts`.
- What a graph store indexes: `nodeSearchTexts()` / `relationSearchTexts()` (`src/core/contracts/searchTexts.ts`), split by `searchTokens()`. SQLite: `indexWords()` in every write transaction. Neo4j: `nodeSearchProperties()` / `relationSearchProperties()` (`neo4jRecords.ts`), written by `writeSearchProperties()` in every write transaction; `toPlainValue()` hides them; `backfillSearchProperties()` in `createConstraints()` fills older records.
- Typed-text match without this search: `GraphStore.searchNodes()` (`GET /api/nodes/search`, MCP `match: "text"`).
- Other names (`Also called:`): OTHER NAMES RULE in `prompts/extraction-system-custom.md`; no code reads it.
- Tests: `test/search.test.ts` (words, merge), `test/graphSearch.test.ts` (both searches in Ask, ingest and the reads), `test/proposalStorage.test.ts` and `test/appDataStore.test.ts` (proposals). The graph stores' own search: `test/helpers/graphStoreContract.ts` (see Providers). `test/mcpSmokeTest.ts` finds a node, a relation and a proposal by half of a name on the configured stores.

## Schema

README: Graph Schema.

- Load and format: `src/core/schema/graphSchema.ts` (`loadGraphSchema`, `formatSchemaCatalog` -> `{{GRAPH_SCHEMA}}`, `formatFieldGuidance` -> `{{FIELD_GUIDANCE}}`, `formatProjectGuidance` -> `{{PROJECT_GUIDANCE}}` (extraction, answer and job prompts), `formatTypesInUse` -> `{{NEIGHBORHOOD_TYPES}}` (nugget job), `mergeSchemaTypes`, `saveEditableGraphSchema`). Writes: `writeFileAtomic()` (temp file + rename, retried on Windows lock errors) for all three writers; stale-save check `schemaContentHash()` in `readEditableGraphSchema` / `saveEditableGraphSchema({ expectedHash })`, sent by `SchemaPanel` through `PUT /api/schema` (required there: 428 without it, 409 when stale; `SchemaPanel` disables Save when the load had no hash).
- Validation: `normalizeGraphPayload()` and optional `validatePropertyConstraints()` in `src/core/ingestion/propertyConstraints.ts` (not called by the pipeline). Tests: `test/fieldGuidance.test.ts` (field guidance and constraints).
- Name prefixes (`nodeTypes[].namePrefix`): kept and validated by `normalizeEntry()` / `normalizeTypeEntries()`, rendered by `formatTypeList()`, helpers `nodeNamePrefix()` / `withNamePrefix()` (all `graphSchema.ts`); marked by `normalizeGraphPayload()` (`missingNamePrefix`, from `buildSchemaRules().namePrefixes`), enforced for new nodes by `resolveGraphPayload()` (`graphResolution.ts`); derived names in `normalizeManualNode()` (`manualRecords.ts`) and `NodeForm.js` (`nodeTypePrefixes` prop from `app.js`); editor column in `components/schema/SchemaEntryList.js` (`showNamePrefix`). Tests: `test/namePrefix.test.ts`.
- Editor: `GET`/`PUT /api/schema`, `components/schema/`. Tests: `test/schemaWrite.test.ts` (atomic writes, stale-save 409), `test/projectGuidance.test.ts`.
- File: `schema/graphSchema.json` (gitignored; template `schema/graphSchema.example.json`).

## Scope

README: Graph Schema (Scope).

- Rules: `src/core/contracts/scope.ts` (typed; `parseScope`, `formatScope`, `scopeByDimension`, `scopeDimensions` (declared dimensions from the schema), `scopeProblems`, `mergeScope`, `scopeFilterEntries`, `matchesScope`, `normalizeScopeFilter`; `rememberScopeDimensions()` is called by `loadGraphSchema()` so `knownScopeDimensions()` feeds the Chroma flags); client copy for display and the pickers in `src/apps/web/lib/scope.js`.
- Switches (config `scope.nodes` / `scope.relations`): `setScopeSettings()` in `createMindMesh()`, `scopeEnabled(kind)` / `getScopeSettings()` in `contracts/scope.ts`; consulted by `recordScope()` (`graphPayload.ts`), `scopeFilterEntries()`, `renderScopeSections()` (`promptRegistry.ts`), `formatFieldGuidance()` (`graphSchema.ts`), `normalizeManualNode/Relation` (`manualRecords.ts`) + `editNode/editRelation` (`hitlService.ts`), the MCP argument objects (`scopeArguments()` in `src/apps/mcp/toolSupport.ts`), and `withGraphSchema()` (`scopeSettings` for the UI; `nodeScopeDimensions` / `relationScopeDimensions` are `null` when off in `app.js`). Tests: `test/scopeRelationsOff.test.ts`, `test/scopeOff.test.ts`.
- Records and validation: scope column in `extractCustomGraph()` / `formatGraphRecords()` (`recordSyntax.ts`), `scope` violations in `normalizeGraphPayload()` (`graphPayload.ts`); client parser `lib/hitlProposal.js`; draft writers `pipelineNodeLine()` / `pipelineRelationLine()` in `app.js`.
- Signals in `resolveGraphPayload(payload, graphStore, { scope })` (`graphResolution.ts`): per-dimension scope change of an existing node, and records touching nodes outside the ingest scope (`outsideScope()`); the ingest scope reaches it through `IngestionService.prepareExtraction({ scope })`. Form edits: `HitlService.requireValidScope()`.
- Storage: `Neo4jGraphStore` (`formatNode`/`formatRelationship`, `scopeCondition()` in `expandFromNodes` and `searchNodes`, per-dimension merge `mergedScope()` / `scopeParameters()` in `applyGraph`; the helpers are in `src/adapters/neo4j/neo4jRecords.ts`); `ChromaVectorStore` (`scopeMetadata()`, `staleScopeFlags()` in `upsertGraphIndex`, `scopeWhere()`, `combineWhere()`; the test fake merges metadata on upsert like Chroma); `ProposalStorage.search()` filters proposals by their ingest `scope` with `matchesScope()`; `MemoryGraphStore.inScope()` and `mergeScope()` in tests. Field guidance lists the dimensions (`formatPropertyGuidance()` in `graphSchema.ts`); the schema's scope `guidance` lines render into `{{SCOPE_GUIDANCE}}` through `formatScopeGuidance()` (`graphSchema.ts`), called by `loadPrompts()` / `buildExtractionPrompt()` (`promptRegistry.ts`).
- Ingest scope: `IngestionService.ingestText({ scope })` -> `formatIngestScope()` (`{{INGEST_SCOPE}}`, `promptRegistry.ts`) and `prepareExtraction({ scope })`; retrieval is not filtered; `HitlService.submit/storeProposal({ scope })`; regeneration reads `note.scope`.
- Read filters: `HybridRagService.scopeFilter()`, `GraphReadService.scopeFilter()`; MCP `scopeArgument()` (one string per dimension) -> `scopeFilter` / `ingestScope` in `scopeArguments()` (`src/apps/mcp/toolSupport.ts`); `test/mcpSmokeTest.ts` builds a blank scope object from the tool schema.
- UI: `components/common/ScopePicker.js` (one select per dimension, in `ChatPanel`, state `workspaceScope` in `app.js`), `components/common/ScopeField.js` (toggle rows per dimension, in `NodeForm`, `RelationForm`), `components/hitl/HitlReviewChecklist.js`, scope chips in `HitlProposalSummary.js`, tooltip rows in `NeoVisGraphPreview.js`.
- Tests: `test/scope.test.ts`.

## Graph Identity and Vector Sync

README: Graph Storage (In Neo4j, In SQLite, Identity and uniqueness, Write behavior), Commands (reindex).

- Write gate: `src/core/graph/graphWriteService.ts` is the only caller of store write methods (`applyPayload`, `writeNode`, `deleteNode`, `writeRelation`, `deleteRelation`, and the maintenance methods `wipeGraph`, `clearGraphVectors`, `reindexVectors`, `repairVectorIndex`, `restoreGraph`); `test/writeGate.test.ts` lists the allowed exceptions. Tests: `test/graphWrite.test.ts` (one graph call for deletes and upserts, vector sync, `VECTOR_SYNC_FAILED`, endpoint check before writing).
- Ids: rules in `src/core/graph/graphIdentity.ts` (`relationIdFor()`, `graphNameFromId()`, `normalizeNodeName()`, `nodeIdFromReference()`, `labelFromName()`; test `test/graphIdentity.test.ts` pins the relation id hash); used by `normalizeGraphPayload()` (`graphPayload.ts`), `normalizeManualNode()` / `normalizeManualRelation()` in `src/core/proposals/manualRecords.ts` (manual and reviewer edits) and `GraphReadService.nodeId()`.
- Unique ids: primary keys in SQLite (`GRAPH_MIGRATIONS`); in Neo4j constraints, `Neo4jGraphStore.ensureConstraints()` in `src/adapters/neo4j/neo4jGraphStore.ts`, called by `applyGraph`, `upsertNode`, `upsertRelation`, `restoreGraph` and the full-text searches; it also creates the full-text indexes (see Search).
- Rename guard: `normalizeManualNode()` (`manualRecords.ts`) and `isNameLocked` in `components/entity/NodeForm.js`.
- Relation re-id on edit: `HitlService.editRelation()` -> `GraphWriteService.writeRelation(relation, { replaceId })` -> `GraphStore.upsertRelation()` (one transaction).
- Vector documents: `nodeDocument()` / `relationDocument()` / `upsertGraphIndex()` in `src/adapters/chroma/chromaVectorStore.ts`.
- Reindex: `src/apps/cli/reindexVectors.ts` and the admin panel -> `GraphWriteService.reindexVectors()` (`fresh` -> `ChromaVectorStore.clearGraphIndex()`), then `ProposalStorage.rebuildIndex()`; repair of missing/orphan vectors: `GraphWriteService.repairVectorIndex()`; graph wipe: `GraphWriteService.wipeGraph()` (`GraphStore.deleteAllKnowledge()` + `clearGraphIndex()`); full Chroma wipe: `src/apps/cli/clearChroma.ts` over `createChromaMaintenanceStore()` (Chroma settings only; default: `ChromaVectorStore.deleteCollections()` of the three configured collections; `--reset` / `--delete-databases`: the Chroma-only `ChromaVectorStore.resetServer()` / `deleteOtherDatabases()`, outside the contracts).

## Providers

README: Provider Interfaces, Commands (provider configs).

- Factories (async; each `import()`s only the configured provider): `src/adapters/llm/providerFactory.ts`, `src/adapters/embedding/providerFactory.ts`, `src/adapters/graph/providerFactory.ts` (`createGraphStore()`: Neo4j or SQLite), `src/adapters/chroma/providerFactory.ts`, `src/adapters/sqlite/providerFactory.ts` (`createAppDataStore()`; `node:sqlite` is built in). Providers that need an optional npm package (`neo4j-driver`, `chromadb`, `@google/genai`) load through `importOptional()` in `src/shared/modules.ts` (missing package -> install hint). Test: `test/lazyDrivers.test.ts` (child process with those packages blocked).
- LLM: `src/adapters/llm/geminiProvider.ts`, `ollamaProvider.ts`, `customHttpProvider.ts` (relay bridge), `hubChatProvider.ts`. Test: `test/llmProviders.test.ts` (hub and Ollama message building).
- Embedding: `src/adapters/embedding/geminiEmbeddingProvider.ts`, `hubEmbeddingProvider.ts`; `chroma` uses Chroma's default embedder.
- Stores: `src/adapters/neo4j/neo4jGraphStore.ts` (record conversion and scope Cypher in `neo4jRecords.ts`), `src/adapters/sqlite/sqliteGraphStore.ts` (rows, walks `stepsFrom()` / `expandFromNodes()`, `findPaths()`, search, writes; `database.ts`, `migrations.ts` `GRAPH_MIGRATIONS` and `wordIndex.ts` beside it), `src/adapters/chroma/chromaVectorStore.ts`, `src/adapters/sqlite/sqliteAppDataStore.ts` (see Proposal Storage).
- Graph store tests: `test/helpers/graphStoreContract.ts` holds the rules both stores follow; `test/graphStore.test.ts` runs them on SQLite and adds what only a file has, `test/graphStoreNeo4j.ts` (`npm run test:neo4j`) runs them on the configured Neo4j with `zztest_` records.
- Requests and parsing for every LLM provider: `src/core/llm/llmRequests.ts` (`extractGraph()`, `generateAnswer()`); test `test/llmRequests.test.ts`.
- Connection checks: `src/apps/cli/testConnections.ts` (`npm run kg:test-db`), `src/apps/cli/testLlm.ts` (`npm run kg:test-llm`); both call the provider factories directly.

## Config and Logging

README: Configuration, Debug Logging.

- `src/core/config.ts` (`getConfig`, `describeRuntime`; `applyPlaceholders` replaces `{{KEY}}` in parsed values, `readReplacementsFile`), local `config.json` / `config.replacements.json`, templates `config.example.json` / `config.replacements.example.json`. Test: `test/config.test.ts`.
- `src/core/logging/debugLogger.ts`: `createDebugLogger({ name, scope })`; `scope` is matched against `logging.scopes`.

## Web UI

README: Web UI.

- Server: `src/apps/api/server.ts` (HTTP only: `createApp(services)` registers the route files in order, plus ask, jobs, schema, ingest, the page routes and the error handler; port from `KG_WEB_PORT` / `PORT`). Route files: `graphRoutes.ts` (`/api/graph`, `/api/nodes*`, `/api/relations*`), `hitlRoutes.ts` (`/api/hitl/*`), `adminRoutes.ts` (`/api/admin/*`); `uploads.ts` (ingest uploads); `routeSupport.ts` (`asyncRoute()`, limit and depth parsers, `requireText()`, `graphResponses()`: `withGraphSchema()` / `withApprovedGraph()` / `hitlGraph()`). Tests: `test/webIngest.test.ts`, `test/webHitl.test.ts`.
- Frontend (`src/apps/web`): `app.js` (App state, handlers, routes; `/admin` renders `AdminApp` instead); `components/common`, `graph` (`NeoVisGraphPreview`, `GraphPanelHeader`, `graphStyle.js`), `chat`, `entity`, `hitl`, `schema`, `jobs`, `admin`; `lib/` (`api.js`, `graphData.js`, `utils.js`, `hitlProposal.js`); `styles.css`.
- Build: `npm run kg:web:build` -> `app.bundle.js` (gitignored; `npm run kg:web` builds it on start).

## Build Without node_modules (dist/)

README: Run without npm install.

- `scripts/buildDist.ts` `buildDist(outDir)` (`npm run build:dist`): esbuild bundles `src/apps/api/server.ts` -> `dist/server/web.js` and `src/apps/mcp/server.ts` -> `dist/server/mcp.js` (shared and lazily loaded parts in `dist/server/*-<hash>.js`), and the browser app -> `dist/web/`. The two folder levels keep `PROJECT_ROOT` (`src/core/config.ts`) and the web folder (`src/apps/api/server.ts`) right.
- PDF: `pdf.worker.mjs` is copied beside the servers; `allowPdfTextWithoutCanvas()` in `src/apps/api/uploads.ts` replaces the native canvas package.
- Both servers' `main()` call `process.chdir(PROJECT_ROOT)`.
- Tests: `test/dist.test.ts` builds into a temporary folder and starts both servers there; `test/helpers/documents.ts` makes the PDF and Word files.

## MCP Server

README: MCP Server.

- `src/apps/mcp/server.ts`: `createMcpServer(services)` builds the capabilities, the scope arguments and the instructions (`instructions.ts` `serverInstructions()`), then registers the tool groups in order and the resources (`resources.ts`). `toolSupport.ts`: `toolRegistrar()` (`registerTool()` / `readTool()`: JSON results, errors mapped to MCP errors), `scopeArguments()`, `proposalAuthor()` (the name on a proposal: `config.mcp.userName`, or the required `author` argument), `ToolContext`, result formatters (`hitlShortRef()`, `proposalSummary()`, `payloadCounts()`). Tools grouped as graph reads in `tools/graphTools.ts` (`search_context` -> `HybridRagService.retrieveContext`; `search_nodes`, `search_relations`, `get_node`, `explore_graph`, `find_paths`, `query_cypher`, `get_schema` -> `src/core/graph/graphReadService.ts` -> `Neo4jGraphStore.expandFromNodes` / `findPaths` / `runReadOnlyQuery`), proposal reads in `tools/proposalTools.ts` (`search_proposals`, `list_proposals`, `get_proposal`; `get_node` pending changes -> `HitlService`), proposing in `tools/ingestTools.ts` (`get_ingest_prompt` -> `IngestionService.retrieveExistingContext` + `buildExtractionPrompt`, `retrievalQuality()`; `submit_ingest` -> `HitlService.submitRecords`; `get_regenerate_prompt` -> `IngestionService.buildHitlRegenerationPrompt`; `submit_regeneration` -> `HitlService.storeRegeneration`; `save_reviewer_notes`), graph jobs in `tools/jobTools.ts` (`get_job_prompt` -> `GraphReadService.requireNode` + `KgJobsService.prepareJob`), and review decisions behind `config.mcp.allowReviewDecisions` (`approve_proposal`, `reject_proposal`; `registerReviewDecisionTools()` in `tools/proposalTools.ts`, registered last); resources `mindmesh://schema`, `mindmesh://graph`, `mindmesh://hitl/notes`, `mindmesh://nodes/{nodeId}`, `mindmesh://relations/{relationId}`. `main()` first calls `routeConsoleToStderr()` (every console method of the process to stderr). Tests: `test/mcpServer.test.ts` (in-memory transport; the console routing in a child process).
- Smoke test: `test/mcpSmokeTest.ts` (throwaway nodes; `cleanUp()` removes the created proposal or nodes).

## Admin Panel

README: Admin Panel.

```text
/admin UI                                          components/admin/AdminApp.js (status, login, tabs; a 401 returns to login)
  -> /api/admin/*                                  src/apps/api/adminRoutes.ts: registerAdminRoutes() (session middleware,
                                                   requireConfirmation(): password again + CONFIRM_WORD for wipes, audited())
       -> AdminService                             src/core/admin/adminService.ts
            overview()                             GraphStore.getDatabaseInfo(), GraphReadService.getSchemaOverview(),
                                                   ChromaVectorStore.listCollectionsWithCounts(), describeRuntime()
            consistency() / repairVectorIndex()    listIds() vs listIndexIds() -> GraphWriteService.repairVectorIndex()
            wipe(target) / reindexVectors()        GraphWriteService.wipeGraph() / clearGraphVectors() / reindexVectors(),
                                                   HitlService.clearAllProposals(), ProposalStorage.clearIndex() /
                                                   rebuildIndex()
            backup()                               readEditableGraphSchema() + getGraphSnapshot() + HitlService.exportProposals()
            restore(backup)                        validateBackup() -> wipe("all") -> saveEditableGraphSchema() ->
                                                   GraphWriteService.restoreGraph() (GraphStore.restoreGraph() +
                                                   upsertGraphIndex()) -> HitlService.importProposals()
            queryCypher() / vectorMatch()          GraphReadService.queryCypher(), ChromaVectorStore.queryCollections()
```

- Auth: `src/core/admin/adminAuth.ts` (`hashPassword`, `verifyPassword`, `AdminSessions`); audit log `src/core/admin/auditLog.ts`; password CLI `src/apps/cli/adminPassword.ts` (`npm run kg:admin:password`).
- Frontend: `components/admin/` (`AdminOverview`, `AdminMaintenance`, `AdminQueryConsole`, `AdminDangerZone` (wipes; `RestoreBackup` card), `AdminAuditLog`, `AdminConfirm`); `app.js` renders `AdminApp` on `/admin`.
- Tests: `test/admin.test.ts` (`createTestServices({ adminPassword })`; a separate app with `adminRouteOptions.sessions` for the lockout).

## Jobs

- `src/core/jobs/kgJobsService.ts`: `prepareJob()` (anchor node, neighbourhood, system prompt and prompt) and `runJob()` (`prepareJob()` + the server LLM), so the web job and MCP send the same prompts. System prompt: `systemPromptFor()` -> `buildJobSystemPrompt()` (`promptRegistry.ts`) with the schema read per job (`currentSchema()`, `schemaConfig` from `createMindMesh()`); neighbourhood text: `formatJobGraphContext()` (scope per item when on). `POST /api/jobs/scanner` and `/api/jobs/nugget`, `components/jobs/JobsPanel.js`, prompts `prompts/job-*.md`. MCP `get_job_prompt` (`src/apps/mcp/tools/jobTools.ts`) returns the prompts for the agent to run. On demand only.
- Tests: `test/jobPrompts.test.ts` (prompt sections), `test/scopeOff.test.ts` (scopes off), `test/mcpServer.test.ts` ("MCP graph jobs"), `test/noLlm.test.ts` (the web job without an LLM).

## Checks

```powershell
npm test                 # no external services: web API + MCP over in-memory stores (test/)
npm run typecheck        # no external services: tsc, strict, writes nothing
npm run kg:test-db       # configured graph store + Chroma
npm run test:neo4j       # the graph store rules on the configured Neo4j (zztest_ records, deleted again)
npm run kg:test-llm      # configured LLM
npm run kg:web:build     # frontend bundle
npm run build:dist       # dist/: both servers and the UI without node_modules
```

Database tests write and delete smoke records. When testing against a real database, use throwaway ids and clean up.

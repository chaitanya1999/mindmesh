# MindMesh Architecture

How the code under `src/` is layered and which files import which. For what each part does, see the README; for where to change a pathway, see `MEMORY_BANK/codeMap.md`. Update this file when a file is added or moved, or when an import crosses a layer. `test/layers.test.ts` enforces the layer rules below.

## Layers

```text
   People (browser)            Coding agents (VS Code, Claude Code)        You (terminal)
         │ HTTP                         │ MCP over stdio                        │
         ▼                              ▼                                       ▼
┌─────────────────────────────── src/apps  "how you reach it" ───────────────────────────────┐
│  web/  Preact UI ──HTTP──► api/  Express server     mcp/  MCP server       cli/  commands  │
│  (runs in the browser)     (web backend)            (tools only)           (ingest, ask,   │
│                                                                             reindex, …)    │
└───────────────┬─────────────────────────────────────────────┬──────────────────────────────┘
                │ once, at startup: createMindMesh(config)    │ every request: call a service
                ▼                                             │ (hitlService.ingestText(), …)
┌──── src/bootstrap  "what it's built from" ─────┐            │
│  createMindMesh.ts  composition root:          │            │
│  reads config, creates the adapters, passes    │            │
│  them into the core services, returns them     │            │
└───────┬───────────────────────────┬────────────┘            │
        │ creates                   │ constructs, injecting   │
        │                           │ the adapters            │
        │                           ▼                         ▼
        │      ┌──────────────────── src/core  "what it does" ─────────────────────────────────┐
        │      │  proposals/ HitlService     ingestion/ IngestionService   rag/ HybridRagService │
        │      │  graph/ GraphReadService, GraphWriteService (the only path for graph writes)   │
        │      │  proposals/ ProposalStorage (the only path for proposal reads and writes)      │
        │      │  search/ GraphSearch (search by words + by meaning over the graph)              │
        │      │  schema/  prompts/  admin/  jobs/  logging/  config.ts                         │
        │      │  never imports an adapter: it calls the stores and the LLM it was given        │
        │      │  reads local files: config.json, schema/graphSchema.json, prompts/*.md         │
        │      └──────────────────────────────┬─────────────────────────────────────────────────┘
        │                                     │ calls methods on the injected instances
        ▼                                     ▼ (graphStore.getNode(), llm.generate(), …)
┌──────────────────────────── src/adapters  "how it talks out" ──────────────────────────────┐
│  graph/       picks the graph store (source of truth): Neo4j or SQLite                     │
│  neo4j/       graph store         ──►  Neo4j                                               │
│  sqlite/      graph store         ──►  SQLite file  (nodes and relations)                  │
│               app data store      ──►  SQLite file  (HITL proposals)                       │
│  chroma/      vector store        ──►  ChromaDB     (derived vectors: graph + proposals)   │
│  embedding/   embedding provider  ──►  Gemini / OpenAI-compatible embedding endpoint       │
│  llm/         LLM provider        ──►  Gemini / Ollama / OpenAI-compatible endpoint        │
└────────────────────────────────────────────────────────────────────────────────────────────┘

src/shared  "small generic tools": toSnakeCase(), previewText(), searchWords(), writeFileAtomic(), isMainModule(),
            importOptional(), httpError().
            Every layer, including the browser bundle, may import it; it imports nothing from the project.
```

Allowed imports (`test/layers.test.ts`):

| Layer | May import |
|---|---|
| `apps` (api, mcp, cli) | `bootstrap`, `core`, `shared`; adapters only in the connection-check CLIs |
| `apps/web` (browser) | itself and `shared` only; it reaches the backend over HTTP |
| `bootstrap` | `core`, `adapters`, `shared` |
| `core` | itself and `shared` |
| `adapters` | other adapters, `core/contracts`, `shared` |
| `shared` | nothing from the project |

Notes:

- **Web UI and web backend are separate apps.** `src/apps/web` is the browser code (Preact, bundled into `app.bundle.js`); it talks to the backend only through `fetch` in `web/lib/api.js`. `src/apps/api/server.ts` is the Express server: it serves the `web/` folder as static files and the `/api/*` routes. `src/apps/api/word-extractor.d.ts` only declares types for that package (it ships none) and imports nothing.
- **`dist/` is a build, not a layer.** `scripts/buildDist.ts` bundles the two servers and the browser app for a machine without npm packages; it imports only esbuild and `src/shared/process.ts`, and nothing in `src/` imports it.
- **Composition root.** `src/bootstrap/createMindMesh.ts` is the one file that knows both core and the adapters. It calls each adapter's `providerFactory.ts` (async: a factory `import()`s only the configured provider, so the npm packages of other providers are never loaded), passes the resulting stores and providers into the service constructors, and returns the services. Tests pass in-memory stores through `overrides`, so the same services run without Neo4j or Chroma.
- **Adapters depending on core is the intended direction**: they implement what core defines. They import `core/contracts/` (the store and provider interfaces, the record types, the scope rules in `scope.ts` that every store builds its filters from, and the texts to index in `searchTexts.ts`), and nothing else from core (`test/layers.test.ts`). The LLM providers only return text; core reads the extraction records out of it (`core/llm/llmRequests.ts`). `test/contracts.typecheck.ts` checks at compile time that every adapter fits its contract, signatures included.
- **Three CLI commands skip the services**: `testConnections.ts` and `testLlm.ts` call the adapter factories as connection checks. `clearChroma.ts` gets the Chroma store alone from the bootstrap (`createChromaMaintenanceStore()`, no embedding model, schema or graph store), so it works when other settings are broken; it deletes the configured collections and, with `--reset` / `--delete-databases`, calls Chroma-only methods outside the contracts (`test/writeGate.test.ts` lists it as an exception).

## File dependencies

Arrows point from the importing file to the imported one. Dotted arrows are imports of `contracts/scope.ts` and `schema/graphSchema.ts`, which most core files use. Thick arrows leave the process. Generated from the `import` statements on 2026-12-19; updated 2026-12-30.

```mermaid
flowchart TB
  %% ---------- outside ----------
  user([Browser user])
  agent([Coding agent])
  term([Terminal])

  %% ---------- apps ----------
  subgraph APPS["src/apps — interfaces"]
    direction LR
    subgraph WEB["web/ (browser code)"]
      webApp["app.js"]
      webComp["components/**"]
      webLib["lib/api.js, graphData.js,<br/>hitlProposal.js, scope.js, utils.js"]
    end
    subgraph API["api/ (Express)"]
      apiServer["server.ts"]
      apiSupport["routeSupport.ts"]
      apiGraphRoutes["graphRoutes.ts"]
      apiHitlRoutes["hitlRoutes.ts"]
      apiUploads["uploads.ts"]
      adminRoutes["adminRoutes.ts"]
    end
    subgraph MCP["mcp/"]
      mcpServer["server.ts"]
      mcpInstr["instructions.ts"]
      mcpSupport["toolSupport.ts"]
      mcpRes["resources.ts"]
      mcpGraphTools["tools/graphTools.ts"]
      mcpPropTools["tools/proposalTools.ts"]
      mcpIngestTools["tools/ingestTools.ts"]
      mcpJobTools["tools/jobTools.ts"]
    end
    subgraph CLI["cli/"]
      cliIngest["ingest.ts"]
      cliAsk["ask.ts"]
      cliReindex["reindexVectors.ts"]
      cliTestConn["testConnections.ts"]
      cliTestLlm["testLlm.ts"]
      cliClear["clearChroma.ts"]
      cliAdminPw["adminPassword.ts"]
      cliRead["readInput.ts"]
    end
  end

  %% ---------- bootstrap ----------
  subgraph BOOT["src/bootstrap — composition root"]
    mindmesh["createMindMesh.ts"]
  end

  %% ---------- core ----------
  subgraph CORE["src/core — engine"]
    config["config.ts"]
    subgraph PROP["proposals/"]
      hitl["hitlService.ts"]
      views["proposalViews.ts"]
      preview["proposalPreview.ts"]
      manual["manualRecords.ts"]
      propStore["proposalStorage.ts"]
      propDoc["proposalDocument.ts"]
    end
    subgraph ING["ingestion/"]
      ingSvc["ingestionService.ts"]
      payload["graphPayload.ts"]
      syntax["recordSyntax.ts"]
      constraints["propertyConstraints.ts"]
      resolution["graphResolution.ts"]
      signals["reviewSignals.ts"]
    end
    subgraph RAG["rag/"]
      ragSvc["hybridRagService.ts"]
      graphCtx["graphContext.ts"]
    end
    subgraph SEARCH["search/"]
      graphSearch["graphSearch.ts"]
      rankFusion["rankFusion.ts"]
      searchSet["searchSettings.ts"]
    end
    subgraph GRAPH["graph/"]
      readSvc["graphReadService.ts"]
      writeSvc["graphWriteService.ts"]
      identity["graphIdentity.ts"]
    end
    subgraph ADMIN["admin/"]
      adminSvc["adminService.ts"]
      adminAuth["adminAuth.ts"]
      auditLog["auditLog.ts"]
    end
    subgraph SCHEMA["schema/"]
      schema["graphSchema.ts"]
    end
    subgraph CONTRACTS["contracts/"]
      scope["scope.ts"]
      searchTexts["searchTexts.ts"]
      contractTypes["records.ts, stores.ts, appData.ts,<br/>providers.ts (types only)"]
    end
    prompts["prompts/promptRegistry.ts"]
    llmReq["llm/llmRequests.ts"]
    caps["capabilities.ts"]
    jobs["jobs/kgJobsService.ts"]
    logger["logging/debugLogger.ts"]
  end

  %% ---------- adapters ----------
  subgraph ADAPTERS["src/adapters — pluggable"]
    direction LR
    subgraph GRA["graph/"]
      graFactory["providerFactory.ts"]
    end
    subgraph NEO["neo4j/"]
      neoStore["neo4jGraphStore.ts"]
      neoRecords["neo4jRecords.ts"]
    end
    subgraph CHR["chroma/"]
      chrFactory["providerFactory.ts"]
      chrStore["chromaVectorStore.ts"]
      chrNone["noVectorStore.ts"]
    end
    subgraph SQL["sqlite/"]
      sqlFactory["providerFactory.ts"]
      sqlGraph["sqliteGraphStore.ts"]
      sqlStore["sqliteAppDataStore.ts"]
      sqlDb["database.ts"]
      sqlWords["wordIndex.ts"]
      sqlMig["migrations.ts"]
      sqlProps["proposals.ts"]
    end
    subgraph EMB["embedding/"]
      embFactory["providerFactory.ts"]
      embGemini["geminiEmbeddingProvider.ts"]
      embHub["hubEmbeddingProvider.ts"]
    end
    subgraph LLM["llm/"]
      llmFactory["providerFactory.ts"]
      llmGemini["geminiProvider.ts"]
      llmOllama["ollamaProvider.ts"]
      llmCustom["customHttpProvider.ts"]
      llmHub["hubChatProvider.ts"]
    end
  end

  %% ---------- shared ----------
  subgraph SHARED["src/shared — generic helpers"]
    sharedText["text.ts"]
    sharedWords["searchWords.ts"]
    sharedFiles["files.ts"]
    sharedProc["process.ts"]
    sharedMods["modules.ts"]
    sharedHttp["httpError.ts"]
  end

  %% ---------- external systems ----------
  neo4jDb[(Neo4j)]
  chromaDb[(ChromaDB)]
  sqliteDb[(SQLite files)]
  geminiApi[[Gemini API]]
  ollamaApi[[Ollama]]
  httpApi[[OpenAI-compatible endpoint]]

  %% entry points
  user --> webApp
  agent -->|stdio| mcpServer
  term --> CLI

  %% web (browser) to backend
  webApp --> webComp
  webApp --> webLib
  webComp --> webLib
  webLib --> sharedText
  webLib ==>|HTTP /api/*| apiServer

  %% api
  apiServer --> mindmesh
  apiServer --> sharedProc
  apiServer --> config
  apiServer --> preview
  apiServer --> adminRoutes
  apiServer --> apiGraphRoutes
  apiServer --> apiHitlRoutes
  apiServer --> apiUploads
  apiServer --> apiSupport
  apiServer --> sharedHttp
  apiGraphRoutes --> apiSupport
  apiHitlRoutes --> apiSupport
  apiHitlRoutes --> preview
  apiUploads --> apiSupport
  apiUploads --> sharedHttp
  apiSupport --> sharedHttp
  apiSupport -.-> scope
  adminRoutes --> apiSupport
  adminRoutes --> sharedHttp
  apiServer -.-> schema
  adminRoutes --> adminAuth
  adminRoutes --> auditLog
  adminRoutes --> adminSvc

  %% mcp
  mcpServer --> mindmesh
  mcpServer --> sharedProc
  mcpServer --> config
  mcpServer --> caps
  mcpServer --> mcpInstr
  mcpServer --> mcpSupport
  mcpServer --> mcpRes
  mcpServer --> mcpGraphTools
  mcpServer --> mcpPropTools
  mcpServer --> mcpIngestTools
  mcpServer --> mcpJobTools
  mcpSupport -.-> scope
  mcpRes -.-> schema
  mcpGraphTools --> mcpSupport
  mcpPropTools --> mcpSupport
  mcpIngestTools --> mcpSupport
  mcpIngestTools --> logger
  mcpIngestTools --> prompts
  mcpIngestTools -.-> scope
  mcpJobTools --> mcpSupport
  mcpJobTools -.-> jobs

  %% cli
  cliIngest --> mindmesh
  cliIngest --> config
  cliIngest --> cliRead
  cliAsk --> mindmesh
  cliAsk --> config
  cliAsk --> cliRead
  cliReindex --> mindmesh
  cliReindex --> config
  cliTestConn --> config
  cliTestConn --> graFactory
  cliTestConn --> chrFactory
  cliTestLlm --> config
  cliTestLlm --> cliRead
  cliTestLlm --> llmFactory
  cliTestLlm --> prompts
  cliTestLlm --> payload
  cliTestLlm --> llmReq
  cliClear --> mindmesh
  cliClear --> config
  cliAdminPw --> adminAuth

  %% composition root
  mindmesh --> adminSvc
  mindmesh --> readSvc
  mindmesh --> writeSvc
  mindmesh --> hitl
  mindmesh --> ingSvc
  mindmesh --> jobs
  jobs --> llmReq
  jobs --> prompts
  jobs -.-> schema
  jobs -.-> scope
  mindmesh --> ragSvc
  mindmesh --> prompts
  mindmesh -.-> scope
  mindmesh --> caps
  caps -.-> contractTypes
  mindmesh --> graFactory
  mindmesh --> chrFactory
  mindmesh --> sqlFactory
  mindmesh --> propStore
  mindmesh --> graphSearch
  mindmesh --> searchSet
  mindmesh --> llmFactory

  %% core internals
  hitl --> writeSvc
  hitl --> payload
  hitl --> syntax
  hitl --> identity
  hitl --> resolution
  hitl --> signals
  hitl --> logger
  hitl --> sharedHttp
  hitl --> views
  hitl --> preview
  hitl --> manual
  hitl --> sharedText
  hitl -->|types| propStore
  propStore --> propDoc
  propStore -.-> scope
  propStore --> rankFusion
  propStore --> searchSet
  propStore --> sharedWords
  views -.-> scope
  preview --> identity
  preview -.-> scope
  manual --> identity
  manual --> sharedText
  manual --> sharedHttp
  manual -.-> schema
  manual -.-> scope
  hitl -.-> schema
  hitl -.-> scope
  ingSvc --> payload
  ingSvc --> syntax
  ingSvc --> identity
  ingSvc --> llmReq
  llmReq --> syntax
  llmReq -.-> contractTypes
  ingSvc --> resolution
  ingSvc --> logger
  ingSvc --> prompts
  ingSvc --> graphCtx
  ingSvc --> sharedText
  ingSvc -.-> schema
  ingSvc -.-> scope
  ragSvc --> graphCtx
  ragSvc --> llmReq
  ragSvc --> logger
  ragSvc --> prompts
  ragSvc --> propDoc
  ragSvc --> sharedText
  ragSvc -->|types| propStore
  ingSvc -->|types| propStore
  ragSvc -.-> schema
  ragSvc -.-> scope
  readSvc --> sharedText
  readSvc --> sharedHttp
  readSvc --> identity
  readSvc -.-> schema
  readSvc --> caps
  readSvc -.-> scope
  readSvc -->|types| graphSearch
  ragSvc -->|types| graphSearch
  ingSvc -->|types| graphSearch
  graphSearch --> rankFusion
  graphSearch --> searchSet
  graphSearch --> sharedWords
  graphSearch -.-> contractTypes
  searchSet -.-> contractTypes
  writeSvc --> resolution
  adminSvc --> config
  adminSvc --> sharedHttp
  adminSvc --> caps
  adminSvc -.-> schema
  prompts -.-> schema
  prompts -.-> scope
  payload --> sharedText
  payload --> identity
  payload -.-> scope
  syntax -->|types| payload
  syntax --> identity
  syntax -.-> scope
  constraints -.-> schema
  identity --> sharedText
  resolution --> identity
  resolution -.-> scope
  graphCtx -.-> scope
  schema --> sharedText
  schema --> sharedFiles
  schema -.-> scope

  %% adapters
  graFactory -->|"import()"| neoStore
  graFactory -->|"import()"| sqlGraph
  graFactory --> sqlFactory
  graFactory --> sharedMods
  neoStore -.->|domain helper| scope
  neoStore --> neoRecords
  neoRecords -.-> scope
  neoRecords --> sharedWords
  neoRecords --> searchTexts
  neoStore ==> neo4jDb
  neoStore --> sharedHttp
  chrFactory -->|"import()"| chrStore
  chrFactory --> chrNone
  chrFactory --> sharedMods
  chrFactory --> embFactory
  chrStore -.->|domain helper| scope
  chrStore ==> chromaDb
  chrStore --> sharedText
  sqlFactory -->|"import()"| sqlStore
  sqlStore --> sqlDb
  sqlStore --> sqlMig
  sqlStore --> sqlProps
  sqlProps --> sqlDb
  sqlProps --> sqlWords
  sqlGraph --> sqlDb
  sqlGraph --> sqlMig
  sqlGraph --> sqlWords
  sqlGraph --> searchTexts
  sqlGraph --> sharedHttp
  sqlGraph -.->|domain helper| scope
  sqlWords --> sharedWords
  sqlDb --> sqlMig
  sqlDb ==> sqliteDb
  embFactory -->|"import()"| embGemini
  embFactory -->|"import()"| embHub
  embFactory --> sharedMods
  embGemini ==> geminiApi
  embHub ==> httpApi
  llmFactory -->|"import()"| llmGemini
  llmFactory -->|"import()"| llmOllama
  llmFactory -->|"import()"| llmCustom
  llmFactory -->|"import()"| llmHub
  llmFactory --> sharedMods
  llmGemini ==> geminiApi
  llmOllama ==> ollamaApi
  llmCustom ==> httpApi
  llmHub ==> httpApi
```

Notes on the graph:

- Edges labelled `import()` load on demand: a factory loads only the configured provider's module (and with it the provider's npm package).
- `apiServer --> preview` and `apiHitlRoutes --> preview` are a single helper import (`buildTriplets`); the API uses the HITL service itself through the services from `createMindMesh()`. `routeSupport.ts` imports only the `MindMesh` type from bootstrap (not drawn).
- `graphReadService.ts` and `graphSchema.ts` imported `graphPayload.ts` only for `toSnakeCase()`; since it moved to `shared/text.ts`, the record parser is used only by ingestion, proposals and the LLM adapters.
- `ingestion/recordSyntax.ts` (the pipe text) imports only the record types from `graphPayload.ts` (normalization), so normalization never depends on the text format. `graph/graphIdentity.ts` is the one place relation ids and node names are derived. `ingestion/propertyConstraints.ts` is used only by tests so far (README Constraint Validation).
- `proposals/proposalStorage.ts` is the only core file that holds the app data store; `HitlService`, `IngestionService` and `HybridRagService` receive it from the composition root (type imports only). `sqlite/` uses Node's built-in `node:sqlite`, so neither of its stores needs an optional package. `graph/providerFactory.ts` picks the graph store and takes `sqlitePath()` from `sqlite/providerFactory.ts`, so both files are found the same way and it can refuse one file for both.
- `search/graphSearch.ts` holds the graph and vector stores for searching; Ask, ingestion and `GraphReadService` receive it from the composition root (type imports only). `shared/searchWords.ts` is shared because both sides use it: core splits the query, the Neo4j and SQLite adapters split what they index.
- `ingestion/reviewSignals.ts` imports nothing from the project; `jobs/kgJobsService.ts` imports `llm/llmRequests.ts`, `prompts/promptRegistry.ts` (`buildJobSystemPrompt`), the schema and the scope helpers.

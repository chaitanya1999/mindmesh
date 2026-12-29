# MindMesh

Prototype personal knowledge management system that extracts graph facts from text/documents, stores approved facts in a graph store (Neo4j, or one SQLite file on a machine without a database server), keeps pending HITL proposals in a SQLite app data store, indexes the approved graph records and the pending proposals in ChromaDB, and answers questions with a hybrid RAG flow: search by words and by meaning, then the graph.

Its working rule is "LLMs suggest, humans approve, schema enforces": extracted facts become HITL proposals that a reviewer approves, edits, or regenerates with notes before they reach the graph (in `auto` mode, clean creates and updates are applied directly; anything with a schema violation, an ambiguity, a contradiction, or a delete still goes to review). The same pipeline is available three ways: the web UI, the CLIs, and an MCP server that lets any MCP-capable coding agent do the LLM reasoning without MindMesh needing its own LLM key.

This README is written for humans and AI agents that need to understand or extend the codebase quickly.

## High-Level Architecture

With `graph.provider: "sqlite"`, read `SqliteGraphStore` for `Neo4jGraphStore`; the flows are the same.

```text
User text
  -> src/apps/cli/ingest.ts
  -> IngestionService
  -> GraphSearch: Neo4j full-text (words) + ChromaVectorStore (meaning), merged by rank, for existing context
  -> Neo4jGraphStore.expandFromNodes() for identity/disambiguation context
  -> pending HITL proposals are found through SQLite full-text and the Chroma proposal index for duplicate avoidance
  -> LLM provider extracts custom line-oriented graph records
  -> normalizeGraphPayload()
  -> HITL proposal stored (SQLite app data store, then the Chroma proposal index) in HITL mode or when reviewReasons() finds any
  -> otherwise Neo4jGraphStore.applyGraph() (one transaction)
  -> ChromaVectorStore vector sync

Question
  -> src/apps/cli/ask.ts
  -> HybridRagService
  -> optional browser-session memory is folded into retrieval/answer context
  -> GraphSearch: Neo4j full-text (words) + ChromaVectorStore (meaning), merged by rank
  -> Neo4jGraphStore.expandFromNodes()
  -> optional pending HITL notes can be included as unverified context
  -> formatGraphContext()
  -> LLM provider generates final answer

Web UI
  -> src/apps/api/server.ts
  -> Express JSON APIs + static files
  -> same IngestionService and HybridRagService used by the CLIs
  -> graph, schema, jobs, and HITL review workspaces
  -> graph preview from Neo4jGraphStore plus pending HITL overlays

HITL review
  -> pending proposal (SQLite app data store, through ProposalStorage)
  -> reviewer edits / reviewer notes + regenerate (HitlService.regenerate)
  -> approve: HitlService.approve() -> GraphWriteService.applyPayload()
  -> Neo4jGraphStore.applyGraph() (one transaction) + ChromaVectorStore vector sync
  -> schema types merged, note deleted

MCP agent (no MindMesh LLM)
  -> src/apps/mcp/server.ts (stdio)
  -> read tools explore the graph and pending proposals (GraphReadService, HitlService)
  -> get_ingest_prompt / get_regenerate_prompt return context + MindMesh prompts
  -> the agent reasons, then submit_ingest / submit_regeneration go through HitlService
```

## Runtime Stack

- Node.js ES modules; package root is the repository root.
- LLM providers:
  - Gemini via `@google/genai`, default model `gemini-2.5-flash`.
  - Ollama via local HTTP API, default model `mistral`.
  - Custom HTTP endpoint via Gemini-style or OpenAI-compatible subproviders.
  - Hub: an OpenAI-compatible chat-completions proxy, default model `gpt-4.1-nano`.
- Graph database: Neo4j using the official `neo4j-driver`. Requires Neo4j 5.23 or later (Community or Enterprise; calendar versions such as 2025.x and 2026.x included). Tested with Community 5.26 and Enterprise 2026.04. Or SQLite in one file, with no server and no npm package (see Graph Storage).
- Vector database: ChromaDB using `chromadb`.
- App data: SQLite through Node's built-in `node:sqlite` (no npm package), in a file of its own: HITL proposals today.
- Embeddings: Gemini `gemini-embedding-001` by default; hub embeddings and Chroma's default embedder are also supported.
- Web server: Express serving JSON APIs and the bundled Preact/CSS frontend.
- Graph UI: Preact for UI state; graph rendering with NeoVis (`neovis.js`).
- MCP server: `@modelcontextprotocol/sdk` over stdio.
- Document ingestion uploads: PDF via `pdf-parse`, DOCX via `mammoth`, and DOC via `word-extractor`.
- Prompt files live under `/prompts`.

## Important Files

The code under `src/` has three layers, plus the code that wires them together and a folder of generic helpers:

- `src/apps/`: the interfaces: `api/` (Express server, the web backend), `mcp/` (MCP server), `cli/` (commands), `web/` (Preact UI, runs in the browser).
- `src/bootstrap/`: the composition root. `createMindMesh()` reads the config, creates the configured adapters, passes them into the core services, and returns the services; the apps call it once at startup.
- `src/core/`: the engine: services, schema, prompts, ingestion, RAG, HITL proposals, admin, config. No database or HTTP code, and no adapter imports: services receive their stores and LLM as constructor arguments.
- `src/adapters/`: the pluggable parts that talk to outside systems: `neo4j/`, `sqlite/`, `chroma/`, `llm/`, `embedding/`, and `graph/`, which picks the graph store.
- `src/shared/`: generic helpers with no MindMesh knowledge (`toSnakeCase()`, `previewText()`, `writeFileAtomic()`, `isMainModule()`, `httpError()`); every layer and the browser bundle may import them.

`test/layers.test.ts` enforces which layer may import which.

Tests and smoke checks live in `test/`. `docs/architecture.md` has the layer diagram and a file-level import graph; `docs/knownIssues.md` lists the known limitations accepted for now.

- `src/core/config.ts`: central config loader. Reads repo-root `config.json`, applies optional `{{KEY}}` placeholders from `config.replacements.json` or caller-supplied replacements, and returns the parsed runtime config.
- `src/apps/cli/readInput.ts`: shared CLI argument parser for `--file`, `--interactive`, `--provider`, `--scope`, and positional text.
- `src/apps/cli/ingest.ts`: ingestion entry point with a large fallback sample graph text.
- `src/apps/cli/ask.ts`: question-answering entry point.
- `src/apps/cli/testConnections.ts`: graph store and Chroma connectivity plus write/query smoke tests.
- `src/apps/cli/testLlm.ts`: provider reachability and graph extraction smoke test.
- `test/`: `npm test` suite (`node:test`): the web API and MCP tools over in-memory stores (`test/helpers/`), the rules every graph store follows (`helpers/graphStoreContract.ts`, run on SQLite by `graphStore.test.ts` and on Neo4j by `npm run test:neo4j`), plus checks that only `GraphWriteService` calls store write methods and only `ProposalStorage` writes proposals (`writeGate.test.ts`) and that no file imports a layer it must not (`layers.test.ts`). `contracts.typecheck.ts` is checked by `npm run typecheck` only: every adapter fits its contract.
- `src/bootstrap/createMindMesh.ts`: composition root. `createMindMesh(config, overrides)` builds the stores and services once for the web server, the MCP server, and the CLIs (tests pass in-memory stores and a scripted LLM as overrides).
- `src/core/contracts/`: what the adapters implement. Store and provider interfaces with their optional capabilities (`stores.ts`, `appData.ts`, `providers.ts`), the record types (`records.ts`), the scope rules every store follows (`scope.ts`), and the texts a graph store indexes for the search by words (`searchTexts.ts`).
- `src/core/capabilities.ts`: which optional store features are present; MCP, the API and the admin panel offer only those (a missing one answers 501).
- `src/core/llm/llmRequests.ts`: builds the extraction and answer requests and parses the model's records; the LLM providers only send and return text.
- `src/core/search/`: the search over approved nodes and relations (`graphSearch.ts`), the merge of result lists by rank (`rankFusion.ts`) and the numbers behind it (`searchSettings.ts`); see Search.
- `src/shared/`: generic helpers that import nothing from the project (snake case, splitting a text into search words, atomic file writes, optional package imports, the run-directly check, errors carrying an HTTP status).
- `scripts/buildDist.ts`: `npm run build:dist`, which builds `dist/`: both servers and the browser app as plain JavaScript that needs no `node_modules` (see Run without npm install). `.gitattributes` keeps those files byte for byte and out of line-by-line diffs.
- `tsconfig.json`: type checking only (`npm run typecheck`, strict); Node runs the `.ts` files directly.
- `.npmrc`: `engine-strict`, so `npm install` refuses a Node.js older than `engines` in `package.json` (see Setup).
- `src/core/proposals/hitlService.ts`: human-in-the-loop decisions. Submit (auto apply or proposal), list, preview, reviewer notes, regenerate, approve, reject, short refs, manual proposals from the main page, and direct reviewer edits.
- `src/core/proposals/proposalStorage.ts`: the one gate for proposal reads and writes. Saves to the app data store, then the proposal index (an index failure is a warning); search by words and by meaning, rebuild of the index. `proposalDocument.ts` is the text that gets embedded.
- `src/core/proposals/proposalViews.ts`, `proposalPreview.ts`, `manualRecords.ts`: plain helpers of the HITL service: list items and filters, pending proposals merged over the approved graph for review, and form fields turned into records.
- `src/core/graph/graphWriteService.ts`: the one gate for graph writes. Graph check, one graph store transaction, Chroma vector sync, and the `VECTOR_SYNC_FAILED` error.
- `src/core/ingestion/ingestionService.ts`: retrieval-augmented extraction: graph and pending-proposal context, the extraction prompt, the LLM call, and `prepareExtraction()` (reconcile, normalize, graph check).
- `src/core/ingestion/recordSyntax.ts`: the pipe-delimited record syntax: reads the model's records (`extractCustomGraph()`) and writes the record text stored on proposals (`formatGraphRecords()`).
- `src/core/ingestion/graphPayload.ts`: the record types, and normalization into stable node and relationship payloads (`normalizeGraphPayload()`).
- `src/core/graph/graphIdentity.ts`: the canonical id rules (`node:<name>`, `rel:<hash>`), node names and default labels.
- `src/core/ingestion/reviewSignals.ts`: detects ambiguity and contradiction review signals in proposed graph records.
- `schema/graphSchema.json`: schema registry for allowed node types, relationship types, required properties, and LLM-facing descriptions.
- `src/core/schema/graphSchema.ts`: loads the schema registry and formats the schema catalog injected into extraction prompts.
- `src/adapters/neo4j/neo4jGraphStore.ts`: Neo4j persistence, search, graph expansion, direct CRUD, and smoke test implementation. `neo4jRecords.ts` beside it turns Neo4j values into records, builds what the full-text indexes read, and holds the scope filter and merge as Cypher.
- `src/adapters/chroma/chromaVectorStore.ts`: Chroma node and relation collections, the proposal index, vector query, and smoke test implementation. `noVectorStore.ts` beside it takes its place when `search.vector` is `false`.
- `src/adapters/sqlite/`: the two SQLite stores. `sqliteGraphStore.ts` (the graph: rows, walks, paths, search, writes), `sqliteAppDataStore.ts` and `proposals.ts` (the proposals), and what both use: `database.ts` (opens a file, WAL, transactions), `migrations.ts` (numbered schema steps of each file), `wordIndex.ts` (the FTS5 word index).
- `src/adapters/embedding/geminiEmbeddingProvider.ts`: Gemini embedding adapter used to precompute Chroma vectors without downloading Hugging Face models.
- `src/adapters/embedding/hubEmbeddingProvider.ts`: OpenAI-compatible hub embedding adapter.
- `src/core/rag/hybridRagService.ts`: entry nodes from the search, graph expansion, context formatting, and final answer generation.
- `src/core/jobs/kgJobsService.ts`: graph jobs: prepares the scanner and nugget prompts (`prepareJob()`, also used by MCP `get_job_prompt`) and runs them on the server LLM (`runJob()`).
- `src/adapters/llm/geminiProvider.ts`, `src/adapters/llm/ollamaProvider.ts`, `src/adapters/llm/customHttpProvider.ts`, and `src/adapters/llm/hubChatProvider.ts`: LLM provider adapters with the same small interface.
- `src/apps/api/server.ts`: Express web entry point (HTTP only: request parsing, uploads, response shapes) for ask, ingest, graph, schema, jobs, and HITL APIs. `createApp(services)` builds the app without listening; the file starts the server only when run directly. The graph, HITL and admin routes are in `graphRoutes.ts`, `hitlRoutes.ts` and `adminRoutes.ts` beside it, document uploads in `uploads.ts`, shared request helpers in `routeSupport.ts`.
- `src/apps/web`: Preact UI. `app.js` (App state/handlers and routes), `components/` (one component per file: `common`, `graph`, `chat`, `entity`, `hitl`, `schema`, `jobs`), `lib/` (shared helpers, including the client-side HITL proposal parser `lib/hitlProposal.js`), `styles.css`, and the built `app.bundle.js` (gitignored build output).
- `src/apps/mcp/server.ts`: MCP server (graph and proposal read tools, ingestion, regeneration, graph job prompts, optional review decisions); `createMcpServer(services)` builds it without a transport, and the file connects stdio only when run directly. The tools live in `src/apps/mcp/tools/` (graph reads, proposals and review decisions, ingestion and regeneration), with `toolSupport.ts`, `instructions.ts` and `resources.ts` beside the server. `test/mcpSmokeTest.ts` is its smoke test.
- `src/core/graph/graphReadService.ts`: read-only graph views for agents: node and relation search, `getNode`, traversal, paths, read-only Cypher, and the schema overview.
- `src/core/prompts/promptRegistry.ts`: loads prompt files and renders the extraction prompt placeholders, including the HITL reviewer revision section.
- `src/core/rag/graphContext.ts`: formats graph context for Ask (`formatGraphContext`) and for extraction (`formatExtractionGraphContext`).
- `src/core/logging/debugLogger.ts`: opt-in, scope-filtered debug log files.
- `src/adapters/{llm,embedding,graph,chroma,sqlite}/providerFactory.ts`: pick the configured provider implementation and load only its npm package.
- `src/apps/cli/reindexVectors.ts`: rebuilds Chroma node/relation vectors from the graph and the proposal index from the app data store; `src/apps/cli/clearChroma.ts`: deletes Chroma collections.
- `src/core/admin/`: admin panel logic. `adminService.ts` (overview, consistency, backup, wipe, reindex, query console), `adminAuth.ts` (password hashing, sessions, lockout), `auditLog.ts`. Routes are in `src/apps/api/adminRoutes.ts`; `src/apps/cli/adminPassword.ts` sets the password.
- `prompts/`: extraction, answer, context-format, and job prompt templates.
- `MEMORY_BANK/`: compressed context for coding agents: `core.md` (purpose and hard rules), `codeMap.md` (where each pathway lives in the code), `activeContext.md` (the current task), `roadmap.md` (planned work). `CLAUDE.md` tells Claude Code how to use them. This README stays the single source for behavior.

## Setup

MindMesh needs Node.js 22.18 or newer (developed on Node 24; the tests also pass on 22.18.0; Node 23 has no FTS5, so it needs `search.bm25: false`, see Search). Run `node --version` to check. It needs two features that are built into Node from that version on: running `.ts` files directly (type stripping) and SQLite (`node:sqlite`, for the app data store and the SQLite graph store). Node 20 has neither and is out of support. `npm install` refuses an older Node (`EBADENGINE`, from `engines` in `package.json` and `engine-strict` in `.npmrc`); `npm run` and `node` do not check, and an older Node started on a `.ts` file fails with `ERR_UNKNOWN_FILE_EXTENSION` (`Unknown file extension ".ts"`). On Node 22, SQLite prints `ExperimentalWarning: SQLite is an experimental feature` on stderr once per process; it is harmless (stdout, which carries the MCP protocol, stays clean). Node 24 prints no warning. The backend and the tests are TypeScript (strict mode); the browser code under `src/apps/web` stays JavaScript. Node runs the `.ts` files directly by stripping the types, with no build step and no generated JavaScript, and `npm run typecheck` checks the types. Only TypeScript that Node can strip is used (no enums, namespaces or constructor parameter properties; `tsconfig.json` enforces it).

Install dependencies from the repo root:

```powershell
npm install
```

The database drivers and provider SDKs (`neo4j-driver`, `chromadb`, `@chroma-core/default-embed`, `@google/genai`) are optional dependencies. `npm install` installs them, but continues if one of them cannot be installed, and MindMesh loads a driver only when its provider is configured (`src/adapters/*/providerFactory.js`). A configured provider whose package is missing stops startup with a message that names the package and the `npm install` command. `npm install --omit=optional` leaves all of them out. It also leaves out the native canvas package that `pdf-parse` draws with; MindMesh only reads text, which works without it (`pdf-parse` prints warnings about it on stderr on the first PDF).

Run Neo4j and ChromaDB locally (neither is needed with `graph.provider: "sqlite"` and `search.vector: false`). Defaults are:

```text
Neo4j bolt: bolt://localhost:7687
Neo4j database: neo4j   (set graph.neo4j.database for a named database)
Chroma: http://localhost:8000
```

Start a local Chroma server with the Python CLI (`pip install chromadb`) from the repository root: `chroma run` keeps its data in `./chroma` (gitignored; `--path <folder>` picks another folder). There is no npm script for it: inside npm scripts, `chroma` resolves to the CLI of the `chromadb` npm package, which on Windows runs only on ARM64. The app data store keeps its SQLite file in the gitignored `data/` folder, `data/appdata/mindmesh.db` by default (created on first start; set by `appData.sqlite.path`).

Create a local POC config and graph schema if needed (`config.json`, `config.replacements.json`, and `schema/graphSchema.json` are gitignored, so a fresh clone only has the examples):

```powershell
Copy-Item .\config.example.json .\config.json
Copy-Item .\config.replacements.example.json .\config.replacements.json
Copy-Item .\schema\graphSchema.example.json .\schema\graphSchema.json
```

Without `schema/graphSchema.json`, ingestion and the server fail with `Graph schema file not found`.

Use placeholders in `config.json` for secrets or machine-specific values, then put the local replacement values in `config.replacements.json`:

```json
{
  "llm": {
    "provider": "gemini",
    "gemini": {
      "apiKey": "{{GEMINI_API_KEY}}",
      "model": "gemini-2.5-flash"
    }
  },
  "graph": {
    "neo4j": {
      "password": "{{NEO4J_PASSWORD}}"
    }
  }
}
```

```json
{
  "GEMINI_API_KEY": "your-key",
  "NEO4J_PASSWORD": "your-password"
}
```

### Run without npm install

For a machine that has Node (24 recommended) but where `npm install` is not possible. Build on a machine that has the packages:

```powershell
npm run build:dist
```

It writes `dist/`, about 7.5 MB of plain JavaScript with every npm package inside (Express, the MCP SDK, `neo4j-driver`, `@google/genai`, the PDF and Word readers, Preact). `dist/` is not gitignored: commit it when the other machine should get a new version (each committed build adds up to 1.8 MB to the repository). It does not rebuild itself, so build again after changing the source; the same source gives the same files.

On the other machine, get the repository (`git pull`, or a copy of the folder; `dist/`, `prompts/` and `schema/` are needed), create `config.json` and `schema/graphSchema.json` once as described in Setup (both are gitignored, so a pull never overwrites them), and set `graph.provider` to `"sqlite"` and `search.vector` to `false`. The graph and the proposals are then two files under `data/`, created at the first start. Start either server, from any folder:

```powershell
node dist/server/web.js
node dist/server/mcp.js
```

An agent's MCP configuration there uses `node` as the command and the full path of `dist/server/mcp.js` as its only argument.

- `chromadb` and its local embedding model are left out, because they contain compiled code. With `search.vector: true` the servers stop at startup and name the missing package.
- `neo4j-driver` is inside, so a Neo4j server that the machine can reach works too (`graph.provider: "neo4j"`).
- To take an existing graph along, download a backup in the admin panel and restore it there (see Admin Panel). It carries the schema, the graph and the pending proposals, whichever graph store it was taken from.
- The CLI commands are not built, except that `node src/apps/cli/adminPassword.ts` uses no npm package and works there as it is.

## Configuration

`getConfig()` reads and parses `config.json` from the repository root, then applies optional replacements to its string values. The config loader does not read application settings from environment variables and does not supply hardcoded fallback defaults; required defaults should live in `config.json` or `config.example.json`. The only environment variables used anywhere are `KG_WEB_PORT` / `PORT` for the web server port.

Replacement model:

1. `config.json` is the complete application config.
2. Placeholders use `{{KEY}}` syntax and are matched by uppercase letters, digits, and underscores, for example `{{GEMINI_API_KEY}}`, `{{NEO4J_PASSWORD}}`, or `{{CHROMA_URL}}`.
3. `config.replacements.json` supplies replacement values from the repository root when the file exists (`config.replacements.example.json` shows the keys `config.example.json` uses). Both files are gitignored.
4. Placeholders are replaced inside the parsed string values, never in the raw JSON text, so values with quotes, backslashes, or Windows paths are kept exactly. A placeholder must therefore sit inside a JSON string. A string that is only a placeholder (`"{{TOP_K}}"`) takes the replacement value with its own type, so numbers and booleans stay numbers and booleans.
5. Callers may pass an explicit map with `getConfig(replacements)`; values from `config.replacements.json` win over it.
6. Unresolved placeholders stay as literal strings and print one warning listing the keys (on stderr). Placeholders for unused providers are therefore harmless. Use `getConfig(replacements, { strict: true })` to fail instead.
7. A `config.replacements.json` that is not valid JSON, or not a JSON object, fails with an error naming the file.

`mcp.allowReviewDecisions` (default `false`) registers the MCP tools `approve_proposal` and `reject_proposal`; see MCP Server.

`mcp.userName` (default empty) is the name put on every proposal and regeneration submitted through this MCP server. When it is empty, the agent has to ask the user for a name; see MCP Server, Conventions.

Relative paths in `config.json` (schema, prompts, logs) mean the repository root: both servers switch to that folder when they start, whatever folder they were started from.

`scope.nodes` and `scope.relations` switch node and relation scopes on; both are off when not set. `config.example.json` turns node scopes on; see Scope.

`graph.provider` picks the graph store: `neo4j` (settings in `graph.neo4j`) or `sqlite` (one file, `graph.sqlite.path`, `data/graph/graph.db` in the example). The other one's settings may stay in the file. See Graph Storage for the differences.

`appData.provider` (`sqlite`, the only one) and `appData.sqlite.path` (relative to the repository root whatever folder a process starts in, so the web server, the MCP server and the CLIs share one file; or absolute; `:memory:` keeps everything in memory and is for tests) say where the app data store keeps HITL proposals. Missing folders are created. When the file does not exist yet, the process creates it and says so on stderr (`[sqlite] Created a new app data store at <full path>.`); a new empty database where one was expected usually means a wrong path. The file is opened with a 5-second busy timeout (set first) and in WAL mode, because the web server and the MCP server open it at the same time. On open, the store brings the database schema up to date (numbered steps in `src/adapters/sqlite/migrations.ts`, tracked in SQLite's `user_version`, each run in one transaction) and refuses a database written by a newer MindMesh. All of this holds for `graph.sqlite.path` too; the two settings must name different files, because each file counts its own schema version. Back the files up with the admin backup (or copy them while no MindMesh process is running).

These settings tune retrieval. A change needs a restart; only switching `search.vector` back on needs a reindex too. A missing key takes the value below, so an older `config.json` keeps working.

| Key | Default | Meaning |
|---|---|---|
| `rag.topK` | 5 | Nodes kept for Ask and MCP `search_context`; each is then expanded |
| `rag.proposalTopK` | 5 | Pending proposals kept for Ask when it includes unapproved knowledge |
| `rag.depth` | 1 (4 in `config.example.json`) | Relation hops Ask expands from those nodes |
| `ingestion.contextTopK` | `rag.topK`, else 25 (25 in `config.example.json`) | Existing nodes ingest looks up for the whole text. A missed node can come back as a duplicate |
| `ingestion.contextProposalTopK` | 5 | Pending proposals ingest finds by search |
| `ingestion.contextRecentProposals` | 10 | Newest pending proposals ingest adds whatever their topic, so a fact submitted a moment ago is not proposed again |
| `ingestion.contextDepth` | `rag.depth`, else 1 | Relation hops ingest expands; 1 keeps the extraction grounded |
| `search.bm25` | true | The search by words (BM25) runs. See Search for both switches |
| `search.vector` | true | The search by meaning (vectors) runs |
| `search.candidates` | 20 | Results taken from each search before merging (the number asked for, when that is higher) |
| `search.bm25Share` | 0.5 | How the places are shared out between results that only one search found, from 0 to 1: 0.5 gives each search half, 0.6 gives 60% to the search by words. What both searches found comes first |
| `search.rrfK` | 60 | Orders the merged results: at 60, being found by both searches counts most; at 10, a 1st place in one search counts more |
| `search.nameWeight` | 1.5 | In the search by words over the graph, how many times more a match in the name counts than one in the description |

`admin.passwordHash` (written by `npm run kg:admin:password`, empty by default, which disables the admin panel) and `admin.sessionMinutes` (default 30) configure the admin panel; see Admin Panel.

Example:

```json
{
  "vector": {
    "chroma": {
      "path": "{{CHROMA_URL}}"
    }
  }
}
```

```json
{
  "CHROMA_URL": "http://localhost:8000"
}
```

Only the LLM provider names `gemini`, `ollama`, `custom`, and `hub`; graph provider names `neo4j` and `sqlite`; the vector provider name `chroma`; the app data provider name `sqlite`; and embedding provider names `gemini`/`hub`/`chroma` are currently implemented.

## Graph Schema

Ingestion is schema-aware. The schema registry lives at `/schema/graphSchema.json` and defines:

- an optional `projectGuidance`: what the project is, rendered into the prompts (see Project guidance)
- allowed node types, each optionally with a name prefix (see Node name prefixes)
- allowed relationship types
- required and optional node/relationship properties
- short descriptions that are injected into the extraction prompt

Suggested types are not stored in the schema file; they live only in HITL proposals (see below).

The schema file is written by the schema editor, by approvals that merge type suggestions, and by admin restore. Every write is atomic (`writeFileAtomic()` in `src/shared/files.ts`: a temp file in the same folder, flushed to disk, then renamed over the file, retried briefly while Windows holds the file), so a crash never leaves a half-written schema. The editor's save is checked against the file it loaded: `GET /api/schema` returns `contentHash`, the editor sends it back as `expectedHash`, and when the file changed in the meantime (another tab, an approval that merged a type, a hand edit) the save is refused with 409 and nothing is written; click Reset to load the current file. The hash is required: a save without `expectedHash` is refused with 428, and the editor disables Save (with a message) when the server sent no hash, so a mismatched editor and server can never skip the check. After updating MindMesh, restart the server. Approvals re-read the file right before merging, so an earlier editor save is kept. Admin restore writes the file directly and overwrites on purpose.

The custom extraction syntax supports schema suggestions without requiring JSON:

```text
NODE_TYPE_SUGGESTION|type_name|description|reason
RELATION_TYPE_SUGGESTION|relation_name|description|reason
```

Unknown node or relationship types are preserved in the proposed payload, recorded as schema violations, and forced into HITL review instead of being applied to the graph. This happens even when ingestion mode is `auto`; the reviewer must update the schema or edit the proposal to approved types before approval can apply mutations.

The default ingestion mode in `config.example.json` is `auto`. Set `ingestion.mode` to `hitl` to store every ingestion as a pending HITL proposal instead of changing the graph.

In `auto` mode only clean creates and updates are applied directly. An extraction becomes a HITL proposal instead when `reviewReasons()` (`src/core/ingestion/reviewSignals.ts`) finds any of:

- a schema violation (including the `relationEndpoint` and `namePrefix` violations from the graph check);
- an `AMBIGUITY:` or `CONTRADICTION:` signal in any record's `metadata`, including the `AMBIGUITY:` the graph check adds when `NODE_CREATE` targets an existing node;
- a `NODE_DELETE` or `RELATION_DELETE` record (a relation re-target is a delete plus a create, so it is reviewed too).

Web/CLI ingest and MCP `submit_ingest` use the same rule and return the reasons as `reviewReasons`. Severity levels per signal (auto-applying only low-severity ones) are planned, not implemented.

### Project guidance

The prompt files are generic: they describe a software project, not a particular one. What the project is and which knowledge matters come from the schema's optional top-level `projectGuidance`, a list of lines (one string also works). `formatProjectGuidance()` renders it as bullets into `{{PROJECT_GUIDANCE}}`, under the PROJECT heading of both `prompts/extraction-system-custom.md` and `prompts/answer-system.md`; without it the section says that no project description is given. Ingest, regeneration, MCP `get_ingest_prompt` and Ask read the schema file at call time, so an edit on `/schema` (JSON tab) applies to the next call without a restart. The graph job prompts (`prompts/job-scanner-system.md`, `prompts/job-nugget-system.md`) are filled by `buildJobSystemPrompt()` with the same formatters, read from the schema file for every job: the scanner gets `{{PROJECT_GUIDANCE}}`, `{{GRAPH_SCHEMA}}`, `{{FIELD_GUIDANCE}}` and, when node scope is on, `{{SCOPE_GUIDANCE}}` (the standard it checks the neighbourhood against); the nugget gets `{{PROJECT_GUIDANCE}}` and `{{NEIGHBORHOOD_TYPES}}` (`formatTypesInUse()`: only the node and relation types found in its neighbourhood, with their descriptions; a type the schema does not approve is marked so). The neighbourhood in the job prompt shows each item's scope when scope is on. A job prompt file without these placeholders is sent as written. `schema/graphSchema.example.json` describes a made-up field-service project; put your own project's description in your local schema file.

### Node name prefixes

A node type can declare `namePrefix` (lowercase letters and digits ending with `_`, for example `"namePrefix": "apex_"`). Every new node of that type must have a name that starts with it. Snake-casing makes names collide across types (Apex class `AccountHelper`, Aura component `AccountHelper` and LWC `accountHelper` all become `account_helper`), and Salesforce keeps API names unique only within one metadata type, so the prefix gives each type its own name space: `apex_account_helper`, `aura_account_helper`. Two types that share one Salesforce name space (`sf_custom_object` and `master_configuration` are both custom objects) share a prefix.

- Prompt: `{{GRAPH_SCHEMA}}` lists the prefix after the type's description (`Name prefix: apex_`), and the prompt file's naming rule tells the model to start new names with it and to keep existing names.
- Check: `normalizeGraphPayload()` marks node records whose name lacks their type's prefix; `resolveGraphPayload()` turns the mark into a `namePrefix` schema violation, plus an `AMBIGUITY:` signal naming the corrected name, only for nodes not yet in the graph. Existing nodes keep their names (names are permanent), so adding a prefix to a type with existing nodes never blocks them. Like any violation it forces review in `auto` mode and blocks approval until the reviewer renames the node. Direct `/hitl` edits are checked the same way and become a proposal when they fail.
- Forms: a new node's Name left empty is derived as prefix + snake_case label (`AccountHelper` -> `apex_account_helper`), on the server and in the form's placeholder. The schema editor has a prefix column for node types and refuses an invalid prefix on save. MCP `get_schema` lists `namePrefix` per node type.
- Other naming conventions are guidance only and never checked. The example schema's scope guidance names a unit's screen field unit, then screen, then field (`roofing_intake_mobile_number`), and gives technical artefacts their type prefix plus the API name, with the exact API name as the label and no unit prefix.

### Scope (business units and modules)

Nodes and relations can carry a `scope`: which parts of the organisation they belong to, in independent named **dimensions** declared by the schema. The example schema declares two: `bu` (business units `roofing`, `electrical`, `plumbing`, `appliance`, `pest`) and `module` (horizontal module teams `warranty`, `billing`, `dispatch`, `payments`). The engine knows only "named list dimensions"; the dimensions, their allowed values, and their guidance come from the `dimensions` list of the `scope` field descriptor in `nodeProperties.fields` (and `relationshipProperties.fields` for relations, which falls back to the node dimensions): `{ name, label, description, allowedValues }`. Without declared dimensions any `dimension:value` is accepted. Each kind is switched on in config with `scope.nodes` and `scope.relations`; both are off when not set (`config.example.json` turns node scopes on). The rules are in `src/core/contracts/scope.ts`, part of the contracts every store follows when filtering. An existing local `schema/graphSchema.json` needs the two `scope` descriptors copied from `graphSchema.example.json`; the pickers and the validation read the dimensions from there.

- A scope is a list of `dimension:value` entries, stored in the graph as `["bu:electrical", "bu:roofing", "module:warranty"]` and written in records as `bu:electrical,roofing;module:warranty`. A dimension without entries is not stated (unknown, or not applicable). There are no rules between dimensions: a node can have a module and no business unit.
- There is no value meaning "all units": an item shared by several units lists them, and a new unit is added to existing nodes later through review. A value without a dimension (`roofing`), an unknown dimension, or a value the dimension does not allow is a `scope` schema violation, so the record goes to review.
- Scope guidance is split in two. The prompt file's SCOPE RULES hold only generic rules (syntax, independent dimensions, no "all" value, reading from the selected scope, update merging). Domain rules live in the schema: the `guidance` list of each `scope` field descriptor (one line per rule) is rendered as bullets into `{{SCOPE_GUIDANCE}}` right after them, for the kinds of scope switched on (`formatScopeGuidance()`), and each dimension's `description` appears in the field guidance. In the example schema the node guidance says that business-unit specific concepts are named with the unit as a prefix (`roofing_intake_screen`, `electrical_intake_screen`, because the same concept in two units is two nodes), that a screen's field is named unit, screen, field (`roofing_intake_mobile_number`), that shared technical artefacts get their type's name prefix and their API name without a unit prefix (see Node name prefixes), and that module items get the module dimension and no prefix. MindMesh never derives the scope from the name.
- A switched-off kind keeps its column in the record format, but values in it are dropped with a warning (and the stored proposal text is rewritten without them). The prompt leaves out that kind's scope rules and field guidance and tells the model to leave the field empty (`{{#SCOPE_NODES}}` / `{{^SCOPE_NODES}}` and `SCOPE_RELATIONS` blocks in the template, rendered by `renderScopeSections()`). Filters ignore it, direct edits keep the stored value, the MCP tools do not offer that `scope` argument, and the UI hides the field (and, for nodes, the pickers); `/api/graph` and the HITL preview endpoints return `scopeSettings`. Stored scopes are never removed.
- Filtering (Ask and the MCP read tools; not ingest) takes at most one value per dimension (`bu:roofing;module:warranty`, or `{ "bu": "roofing", "module": "warranty" }`). For each filtered dimension an item matches when it states that value or states no value for that dimension; dimensions not in the filter are ignored. So `bu = roofing` keeps `bu:roofing` and `bu:electrical,roofing` nodes and nodes with no `bu` (including module-only nodes such as `module:warranty`), and leaves out `bu:electrical` nodes; `module = warranty` also keeps nodes with no module. A blank filter matches everything. Graph expansion does not follow a neighbour or a relation that fails the filter. When filtered results miss something, search without a scope.
- Writes: in a payload apply (ingest, approval) each dimension a record states replaces that dimension, and the dimensions it leaves out keep their stored values (a blank scope keeps everything), like `description`. Direct reviewer edits set the scope exactly as submitted (an empty selection clears it). A record that replaces a non-empty dimension of an existing node gets an `AMBIGUITY:` signal (`bu of "x" changes from roofing to electrical`), so auto mode sends it to review; adding a dimension the node does not state is not flagged.
- The ingest scope (web pickers, MCP `scope`, CLI `--scope`) frames the reasoning; it does not filter the retrieved context. The model sees every unit's nodes, each labelled with its scope, so it can reuse the selected unit's own node and link to another unit's node only when the input refers to it. The scope is named in the prompt through `{{INGEST_SCOPE}}` and stored on the proposal; regeneration reuses it. It does not stamp a scope on records: the model (or reviewer) sets record scopes, following the SCOPE RULES in the extraction prompt.
- With an ingest scope, a record that touches an existing node that fails it as a filter gets an `AMBIGUITY:` signal, so it always goes to review: a node record (`"roofing_intake_screen" is scoped bu:roofing, outside this input's scope bu:electrical`) or a relation using such a node as an endpoint. Nodes that state no value in the ingest scope's dimensions are never flagged.
- Chroma filters cannot match a missing metadata key, so every vector carries a `scoped:<dimension>` flag for each declared dimension (see Vector Index). After adding a dimension to the schema, run `npm run kg:reindex-vectors` before filtering on it.

### Property Descriptors (Schema-Driven Field Guidance)

`schema/graphSchema.json` supports per-property descriptor objects in `nodeProperties.fields` and `relationshipProperties.fields`. Each descriptor includes:

- `name`: property key (e.g., `name`, `label`, `description`, `information`, `metadata`)
- `description`: brief human-facing guidance for the property
- `constraints` (optional): machine-readable guidance such as `pattern` (regex), `immutable` flag, `maxLength`, and `allowedValues`

Example node property descriptor:

```json
{
  "name": "name",
  "description": "Unique node identifier used for identity and lookup.",
  "constraints": {
    "pattern": "^[a-z0-9_]+$",
    "immutable": true
  }
}
```

These descriptors are rendered by `formatFieldGuidance()` in `src/core/schema/graphSchema.ts` and injected through the dedicated `{{FIELD_GUIDANCE}}` placeholder in `prompts/extraction-system-custom.md`, separate from the type catalog in `{{GRAPH_SCHEMA}}` (rendered by `formatSchemaCatalog()`).

How to add or modify property descriptors:

1. Edit `schema/graphSchema.json` and add/update entries in `nodeProperties.fields` or `relationshipProperties.fields`.
2. Each entry requires at minimum a `name` and `description`. The `constraints` object is optional.
3. The next ingestion run automatically includes the updated guidance in the extraction prompt.
4. Constraints are guidance for the model; the pipeline does not enforce them (see below).

#### Constraint Validation (Optional)

`validatePropertyConstraints()` in `src/core/ingestion/propertyConstraints.ts` provides optional runtime validation of payload fields against schema-defined constraints. It supports:

- `pattern`: regex validation against field values
- `maxLength`: maximum string length check
- `allowedValues`: whitelist of acceptable values
- `immutable`: documented as a constraint (immutability enforcement requires DB state comparison and is not implemented in the stateless validator)

Validation is modular and toggleable. Callers pass `{ strict: true }` to get both violation objects and error strings, or use the default mode for warning-only violations. No ingestion, review or MCP path calls it today, so constraints act only as prompt guidance; enforcing them means calling it from the pipeline (for example in `IngestionService.prepareExtraction()`).

Approved schema terms live only in the top-level `nodeTypes` and `relationshipTypes` arrays. Type suggestions (explicit `*_TYPE_SUGGESTION` records, or unknown types used in records) stay inside the HITL proposal. When the reviewer approves the proposal, `mergeSchemaTypes()` adds the suggested types directly to the approved arrays. Types are never promoted automatically.

## Debug Logging

Ingestion and ask debug logging are opt-in because logs can contain full user text, prompts, graph context, and raw LLM output.

Enable it in `/config.json`:

```json
{
  "logging": {
    "enabled": true,
    "directory": ".//logs",
    "scopes": ["ingest", "ask"]
  }
}
```

Each ingest run writes a timestamped `ingest-*.log` file containing:

- console progress lines from the ingestion flow
- runtime/schema settings
- retrieved ingestion context summary
- existing graph context and pending HITL context used for identity resolution
- rendered extraction prompt sent to the LLM
- raw LLM extraction response
- parsed extraction payload
- normalized graph payload
- stored HITL proposal details when HITL mode is active
- exception details when the ingest flow fails

Each HITL regeneration from the web UI writes a timestamped `ingest-regenerate-*.log` file (enabled by the `ingest` scope) containing the reviewer notes, the rendered regeneration prompt, the raw LLM response, and exception details on failure. Agent regenerations through MCP run no LLM on the server and write no log.

Each ask run writes a timestamped `ask-*.log` file containing:

- console progress lines from the ask flow
- runtime retrieval settings
- user query
- entry nodes the search found, with `matchedBy` and distance
- expanded graph summary
- formatted graph context
- browser-session memory and unverified HITL context when provided
- rendered answer prompt sent to the LLM
- raw LLM answer response
- exception details when the ask flow fails

## MCP Server

MindMesh exposes an MCP (Model Context Protocol) server over stdio so that a coding agent (for example Claude Code in an IDE) can explore the knowledge graph and propose new knowledge without MindMesh calling its own LLM. The agent does all reasoning; the server retrieves context, hands out MindMesh's extraction prompts, and stores the agent's records through the same HITL path as the web UI.

Start the MCP server:

```powershell
npm run kg:mcp
```

stdout carries the MCP protocol, so the server sends all of its console output to stderr: every console method, including `console.debug`, `dir` and `table`, which Node writes to stdout without going through `console.log`. Code that writes to `process.stdout` directly is not redirected.

### Connecting an agent

Agents start the server through the npm script, so their configuration names the repository folder, not a file inside it (files may move; the script is kept up to date):

```text
npm run --silent --prefix <path-to-mindmesh> kg:mcp
```

- `--silent` is required: without it npm prints a `> mindmesh ... kg:mcp` banner to stdout, which breaks the MCP protocol.
- `--prefix` points npm at the repository, and npm runs the script from there, so the agent can start it from any folder.
- Without `npm install`, the command is `node <path-to-mindmesh>/dist/server/mcp.js` (see Run without npm install).

VS Code (`.vscode/mcp.json` in the workspace, or the user-level MCP configuration):

```json
{
  "servers": {
    "mindmesh": {
      "type": "stdio",
      "command": "npm",
      "args": ["run", "--silent", "--prefix", "D:/path/to/mindmesh", "kg:mcp"]
    }
  }
}
```

Clients that take a command line (for example Claude Code):

```powershell
claude mcp add mindmesh -- npm run --silent --prefix D:/path/to/mindmesh kg:mcp
```

On Windows, if a client cannot start `npm`, use `npm.cmd` as the command. After pulling changes, restart the MCP server from the client so it loads the new code.

### Conventions

- Tool names are `verb_noun` in snake_case. Descriptions carry the workflow; the agent needs no extra setup.
- `find_paths` and `query_cypher` exist only when the graph store supports them (capabilities `paths`, `cypher`; see Provider Interfaces). With Neo4j both are registered; with SQLite there is no `query_cypher`.
- Search results say how they were found: `matchedBy` lists `text` (by words) and `meaning` (by vectors), and `distance` is the vector distance, null when only the words matched. Results are ordered best first by the merged rank, not by `distance` (see Search).
- `node`, `from`, and `to` accept a node id (`node:booking_screen`) or a bare name (`booking_screen`); `ref` accepts a proposal id or a short ref (`#d964db`).
- One node shape (`id`, `name`, `label`, `type`, `description`, `scope`) and one relation shape (`id`, `relation`, `sourceId`, `targetId`, `information`, `description`, `scope`).
- `scope` arguments are an object with one string per scope dimension declared in the schema when the server starts (a `"bu:roofing;module:warranty"` string when none are declared), and exist only for the kinds of scope switched on in config: node scopes add it to `search_context`, `search_nodes`, `explore_graph`, `list_proposals`, `get_ingest_prompt`, and `submit_ingest`; relation scopes add it to `search_relations`. On the read tools it is an optional filter (see Scope). On `get_ingest_prompt` and `submit_ingest` it is required with a value for every dimension, and the description tells the agent to ask the user for each dimension they have not given; `""` means none for that dimension. Records are always read from Neo4j; vectors whose node is gone are skipped.
- A proposal needs the name of the person it comes from. When `mcp.userName` is empty, `author` is required on `submit_ingest` and `submit_regeneration`, and the server instructions tell the agent to ask the user once per chat and never to guess. A missing or blank name, or a stand-in such as `mcp-agent` or `user`, is refused before anything is stored or applied. When `mcp.userName` is set, the two tools have no `author` argument and the server uses that name. The name is not proof of identity.
- Pending proposals are unverified: every pending item carries `verified: false` and a `ref`.
- Read tools are marked `readOnlyHint`; `submit_regeneration` and the review decisions are marked `destructiveHint` (and `submit_ingest` too in `auto` mode, where it can apply updates).
- Errors for bad input or unknown ids are `InvalidParams`; an unknown node points the agent to `search_nodes`.

### Approved graph (read-only)

- `search_context` — `{ query, includePending?, depth?, scope? }`. MindMesh's Ask retrieval without an answer prompt: the nodes that fit best by words and by meaning, expanded `depth` hops (0..4, default the server setting), formatted as context, plus the entry nodes with `matchedBy` and distance. The query has to stand on its own, because MindMesh does not see the conversation. `includePending` adds pending proposals as unverified knowledge.
- `search_nodes` — `{ query, match?, type?, scope?, limit? }`. `match: "hybrid"` (default) searches by words and by meaning and merges both (see Search); `match: "text"` finds the query exactly as typed, also inside words, in id, label, name, type, and description (case-insensitive, exact label/name matches first). `type` filters by node type. `limit` 1..50, default 10.
- `search_relations` — `{ query, relationType?, scope?, limit? }`. Search over the relations by words (names of both endpoints, relation type, information, description) and by meaning; each result also has its `source` and `target` node (`id`, `label`, `type`).
- `get_node` — `{ node, includePending? }`. The node, `relationCount`, and its relations grouped as `outgoing` / `incoming` by relation type. `includePending` (default true) adds `pendingChanges`: pending proposals that would change the node or a relation using it.
- `explore_graph` — `{ from, depth?, direction?, relationTypes?, nodeTypes?, scope?, limit? }`. Breadth-first walk from one node, or from a list of up to 50 (one combined result without duplicates), 1..4 hops (default 1). An unknown start node is an error that names every unknown one. `direction: "out"` follows relations the node starts (what it uses), `"in"` relations pointing at it (what uses it), `"both"` (default) all. Each node carries its hop `distance` from the nearest start node; `truncated` is true when `limit` (default 100, max 500, for the whole result) cut it; start nodes count towards it but are always returned.
- `find_paths` — `{ from, to, maxDepth?, relationTypes?, limit? }`. Shortest paths in either direction, up to `maxDepth` relations (1..6, default 4); each path has a readable `summary` (`A -[uses]-> B <-[contains]- C`), its nodes, and its relations.
- `query_cypher` — `{ cypher, params?, limit? }`. One read-only Cypher query for answers the fixed tools would need many calls for. Neo4j's `EXPLAIN` must report the query as read-only (`r`), it runs in a read transaction with a 10 second timeout, and at most `limit` rows (default 100, max 500) are returned, with `truncated`. `LOAD CSV`, `dbms.*`, `apoc.*`, and `SHOW` commands other than `SHOW INDEXES` / `SHOW CONSTRAINTS` are refused. Values come back as plain JSON (integers as numbers, nodes and relationships as their properties).
- `get_schema` — `{}`. Approved node and relation types with descriptions and how many nodes or relations use each, `totals`, `unapprovedTypesInGraph` (types still in the graph but no longer in the schema), `scopeDimensions` (the declared scope dimensions with their allowed values, or null), and the field guidance.

### Pending proposals (read-only, unverified)

- `search_proposals` — `{ query, limit? }`. Search over pending proposals by words (original input and records) and by meaning; short summaries (`ref`, author, source, counts, signals, reviewer notes, `matchedBy`, distance).
- `list_proposals` — `{ signal?, operation?, author?, source?, scope?, limit? }`. The review queue, oldest first, with `total`. Filters (`signal`: `ambiguity` / `contradiction`; `operation`: `create` / `update` / `delete`; `author`; `source`; `scope`, matched against the proposal's ingest scope like a node scope) apply to every pending proposal before `limit` (default 20).
- `get_proposal` — `{ ref }`. The proposal detail (input, pipe text, parsed `records`) and `changes`: one entry per record with `proposed` and `current` values (`current` is null for a new record, `proposed` is null for a delete) and its review signal.

### Proposing knowledge

- `get_ingest_prompt` — `{ text, scope }`. Runs MindMesh's default retrieval (not filtered by `scope`, which the prompt names), and returns `extractionSystemPrompt` (the exact extraction prompt: record format, schema types, field guidance, retrieved context, the text), `retrievedNodes`, `pendingNodes`, `retrievalQuality` (entry-node count, closest distance, and a note), `ingestionMode`, `scope`, and `instructions`.
- `submit_ingest` — `{ records, text, scope, author, source? }`. `scope` is stored on the proposal and used for the out-of-scope review signal. Submits the agent's record block. It is prepared exactly like a web ingestion (reconciled with pending proposals, normalized, checked against the graph), then applied in `auto` mode when clean or stored as a proposal (see Graph Schema for the review reasons). Returns `status`, `applied`, `ref` and `id` when pending, `reviewReasons`, `counts`, `nodeIds`, `relationIds`, `schemaViolations`, and `schemaWarnings`.
- `get_regenerate_prompt` — `{ ref, notes? }`. The extraction prompt plus the reviewer-revision section for one proposal. `notes` from chat win over notes saved in the HITL UI; one of them is required. Also returns the original text, the previous proposal, `retrievedNodes`, and `instructions`. The proposal itself is excluded from pending context.
- `submit_regeneration` — `{ ref, records, notes?, author }`. Overwrites the pending proposal with the revised records, saves the notes, and marks it regenerated with origin `agent`. A block with no records is rejected and the proposal is left unchanged.
- `save_reviewer_notes` — `{ ref, notes }`. Saves (replaces) the reviewer notes on a proposal.

### Graph jobs

- `get_job_prompt` — `{ job, node?, depth? }`. Prepares a graph job for the agent to run: `scanner` (quality risks: contradictions, possible duplicates, missing or vague information) or `nugget` (one short piece of knowledge to revisit). Returns `systemPrompt` and `prompt`, the same prompts the web job sends to the server LLM, with the neighbourhood of `node` (or a random node) `depth` hops deep (0..4, default 2) filled in, plus `anchorNode`, the `neighbourhood` size, and `instructions`. The agent shows the result; nothing is stored. To act on a finding, the agent proposes a change through `get_ingest_prompt` / `submit_ingest`.

### Review decisions (off by default)

Registered only when `mcp.allowReviewDecisions` is `true` in `config.json` (default `false`); otherwise the server cannot approve or reject, whatever the agent does.

- `approve_proposal` — `{ ref, reviewer, records? }`. Exactly like Approve in the HITL UI, optionally with edited records: schema check, approved type suggestions merged, graph applied through `GraphWriteService`, proposal removed. Logged to stderr.
- `reject_proposal` — `{ ref, reviewer, reason }`. Deletes the proposal. The reason is logged to stderr only; MindMesh keeps no proposal history yet.

### Resources

- `mindmesh://schema` — the editable graph schema.
- `mindmesh://graph` — graph preview.
- `mindmesh://hitl/notes` — pending HITL proposals.
- `mindmesh://nodes/{nodeId}` — a single graph node.
- `mindmesh://relations/{relationId}` — a single graph relation.

### Agent workflows

The tool descriptions, the `instructions` returned by the prompt tools, and the server instructions describe these; the user configures nothing.

- Question: `search_context` first; then `search_nodes`, `get_node`, `explore_graph`, `find_paths`, or `query_cypher` when it misses something. Cite node and relation ids; keep pending knowledge separate.
- Ingestion: ask the user for the scope, and once per chat for their name, if not given → `get_ingest_prompt` → check every entity in the text against `retrievedNodes` / `pendingNodes` and look up the missing ones (`search_nodes` by name, then by a short description; `get_node` to confirm) → extract, reusing exact names → `submit_ingest` → report the outcome and `ref`.
- Regeneration: `get_regenerate_prompt` → apply the notes, keeping unchanged records → `submit_regeneration` → report the `ref`.
- Graph job: `get_job_prompt` → run `systemPrompt` and `prompt` → show the result; propose fixes through ingestion.
- Review: `list_proposals` / `search_proposals` → `get_proposal` → `save_reviewer_notes`; approval by a person in the HITL UI, or with `approve_proposal` / `reject_proposal` when enabled and the user explicitly asks.

The MCP server never creates an LLM provider. `test/mcpSmokeTest.ts` (uses the stores in `config.json`, which must be running) starts the server over stdio, calls the main tools, checks that stdout carries only protocol messages, and removes its throwaway nodes or proposal afterwards. Tests: `test/mcpServer.test.ts`.

## Admin Panel

`/admin` is a password-protected maintenance page for the owner. It is reachable from any machine that can reach the web server, so it relies on the password alone.

Setup: run `npm run kg:admin:password` on the machine running MindMesh, then restart the web server. The command asks for the password twice, without echoing it (at least 10 characters), and stores only a scrypt hash in `admin.passwordHash` of `config.json`. It keeps the file's placeholders and line endings. Run it again to change the password; `--stdin` reads the password from standard input (exactly; only the line break is stripped), and `--config <path>` writes to another config file. Until a hash is set, `/admin` shows setup instructions and every `/api/admin` route returns 503.

Security:

- Login creates an in-memory session (cookie `mm_admin`: `HttpOnly`, `SameSite=Strict`, `Path=/api/admin`), valid for `admin.sessionMinutes` (default 30). Restarting the server ends all sessions.
- Five wrong passwords from one address lock it out for 15 minutes (status 429). Wrong passwords count both at login and when re-entering the password for a wipe.
- The four wipes and the restore need a session, the password again, and the typed confirmation word `DELETE`. The UI keeps their buttons disabled until both are entered. Reindex and Repair rebuild only derived vectors, so they need just the session (and a browser confirm for Reindex).
- Over plain HTTP the password and the session cookie travel unencrypted. Use the admin panel from another machine only on a trusted network, or put HTTPS in front of the server.
- Every login, rejected password, backup download, wipe, restore, reindex, and repair (with its outcome) is appended as one JSON line to `admin-audit.log` in `logging.directory`. Passwords are never logged.

Tabs:

- **Overview**: runtime (providers, models, database names and addresses), the graph database's product, version, name and indexes (with Neo4j also its edition, constraints, and the number of nodes outside `KnowledgeNode`), node and relation counts per type, every Chroma collection with its role (`nodes`, `relations`, `proposals` for the proposal index, or other) and count, and the number of pending proposals (from the app data store). The runtime list includes the app data provider and path. Schema health lists types present in the graph but missing from the schema, and approved types no node or relation uses.
- **Maintenance**:
  - (Only with vectors, see Search.) The consistency check compares the graph's ids with the node and relation vectors and reports records without a vector and vectors without a record. **Repair** indexes the missing records and deletes the orphan vectors.
  - **Download backup** saves a JSON file (`format: "mindmesh-backup"`, `version: 2`) with the graph schema (the schema file's content: types, field guidance, scope dimensions), the graph (up to 10000 nodes; `truncated` says when there were more) and all pending proposals, the only data that cannot be rebuilt. Vectors are not included; they are rebuilt from the graph.
- **Query console** (each part shows only when the stores support it: capabilities `cypher` and `vectorInspection`, see Provider Interfaces): read-only Cypher with JSON parameters and a row limit, under the same rules as MCP `query_cypher`, with the results in a table. Vector match runs one text query against the selected Chroma collections and lists the top matches per collection; a collection that fails (for example one built with another embedding) shows its error without stopping the others.
- **Danger zone** (with `search.vector: false`, Reindex and Delete graph vectors are hidden, and their API routes answer 501):
  - **Reindex** rebuilds `kg_nodes` and `kg_relationships` from the graph and the proposal index from the app data store, like `npm run kg:reindex-vectors`.
  - **Delete the graph** removes every MindMesh node and relation and clears the graph vectors to keep the stores in sync. In Neo4j, `KnowledgeNode`s are deleted in batches of 1000; other node labels, constraints, and indexes are kept.
  - **Delete graph vectors** clears every derived vector: `kg_nodes`, `kg_relationships` and the proposal index. The proposals themselves are kept. Run Reindex afterwards (Repair restores only the graph vectors).
  - **Delete all proposals** deletes every proposal from the app data store and clears the proposal index.
  - **Delete everything** does all of the above.
  - **Restore from backup** replaces everything with a backup file. Choosing the file shows its export time, source database and counts (and a warning when it was truncated) before anything happens. On confirmation the server checks the whole file first (format, `version: 2`, schema, node ids `node:<name>` with a type, unique relation ids starting with `rel:` whose endpoints are nodes in the file, proposals with an id and text); a bad file is refused with the first problems listed and nothing is changed. Then it deletes the graph, its vectors and all proposals (like **Delete everything**), writes the schema file, writes the nodes and relations exactly as backed up (fields, scopes and timestamps) in one graph store transaction, indexes their vectors from what it stored, and writes the proposals back with their ids, authors, reviewer notes and regeneration history (list counts are recomputed from the text), all of them in one SQLite transaction, then indexes them in batches of 100. A backup restores into either graph store, whichever it was taken from. Version 1 backups (without a schema) cannot be restored.
  - Download a backup first.
- **Audit log**: the newest admin actions.

Graph and vector maintenance goes through `GraphWriteService` like every other graph write; proposal wipes and the proposal index go through `HitlService` and `ProposalStorage`.

API (session required, except `status`, `login` and `logout`):

- `GET /api/admin/status`: `{ configured, authenticated }`.
- `POST /api/admin/login` `{ password }`, `POST /api/admin/logout`.
- `GET /api/admin/overview`, `GET /api/admin/consistency`, `GET /api/admin/audit?limit=100`.
- `GET /api/admin/backup`: the backup as a JSON attachment.
- `POST /api/admin/consistency/repair`, `POST /api/admin/reindex`.
- `POST /api/admin/wipe` `{ target, password, confirm: "DELETE" }`, with `target` = `graph`, `vectors`, `proposals`, or `all`.
- `POST /api/admin/restore` `{ backup, password, confirm: "DELETE" }`: replaces schema, graph, vectors and proposals with `backup` (the parsed file); returns the deleted and restored counts and `truncated`. Request bodies are limited to 25 MB.
- `POST /api/admin/query/cypher` `{ cypher, params, limit }`, `POST /api/admin/query/vector` `{ query, collections, topK }` (`topK` 1-20, default 5).

Tests: `test/admin.test.ts`.

## Commands

Test both databases:

```powershell
npm run kg:test-db
```

Test the selected LLM provider:

```powershell
npm run kg:test-llm
```

Run the test suite without external services (`node:test`; web API and MCP tools over in-memory stores and a scripted LLM, files in `test/`):

```powershell
npm test
```

Check that Neo4j follows the same rules as the SQLite graph store (`test/helpers/graphStoreContract.ts`). It runs on the Neo4j database in `config.json`, also when `graph.provider` is `sqlite`, writes only records named `zztest_...`, deletes them, and fails if the number of nodes or relations changed:

```powershell
npm run test:neo4j
```

The `npm test` suite with a coverage report per file (Node's built-in coverage; line, branch and function percentages and the uncovered lines, test files left out). Only files the tests load are listed, so the Neo4j store, the CLIs and the Gemini providers do not appear:

```powershell
npm run test:coverage
```

Check the TypeScript types (`tsc --noEmit` with `tsconfig.json`; writes nothing):

```powershell
npm run typecheck
```

Clear Chroma data:

```powershell
npm run kg:clear-chroma -- --yes
```

By default this deletes the three configured app collections, `kg_nodes`, `kg_relationships` and `kg_proposals` (the proposal index; the proposals stay in the app data store, and `npm run kg:reindex-vectors` rebuilds every collection) and does not require Chroma reset/admin permissions. It reads only the `vector.chroma` settings, so it still works when the schema, graph or embedding settings are broken. To rebuild the vectors without deleting the collections by hand, use `npm run kg:reindex-vectors` instead. The command refuses to run when the configured vector provider is not Chroma.

If your Chroma server allows reset (`allow_reset: true` in the Chroma server config), you can reset the whole server; Chroma can take a few minutes for this:

```powershell
npm run kg:clear-chroma -- --yes --reset
```

If reset is disabled and you need an admin-level tenant/database cleanup, use:

```powershell
npm run kg:clear-chroma -- --yes --delete-databases
```

Reindex the graph into Chroma vectors:

```powershell
npm run kg:reindex-vectors
```

The graph store is the source of truth; Chroma node and relation vectors are derived from it and share the same ids (`node:<name>`, `rel:<hash>`). The npm script runs `src/apps/cli/reindexVectors.ts` with `--fresh`: it empties `kg_nodes` and `kg_relationships` and rebuilds them exactly from the graph, so vectors of items deleted or re-identified directly in the database disappear too. It also rebuilds the proposal index (`kg_proposals`) from the pending proposals in the app data store, in batches of 100; `--fresh` empties it first, and without it entries are only written. The admin **Reindex** does the same with `--fresh`.

`--fresh` refuses to run when the graph has at least `--limit` nodes (default 5000), since vectors beyond the limit would be dropped. To only upsert without emptying the collections first, run the script directly without the flag:

```powershell
node src/apps/cli/reindexVectors.ts
```

Ingest with the hardcoded fallback sample:

```powershell
npm run kg:ingest
```

Ingest CLI text:

```powershell
npm run kg:ingest -- "Booking Screen uses Permit Verification API."
```

Ingest from a file:

```powershell
npm run kg:ingest -- --file .\notes\input.txt
```

Ingest via runtime input:

```powershell
npm run kg:ingest -- --interactive
```

Ingest or ask for one scope (see Scope):

```powershell
npm run kg:ingest -- --scope "bu:roofing" "The Pest Intake screen calls the Permit API."
npm run kg:ask -- --scope "bu:roofing;module:warranty" "What does the dedupe rule check?"
```

Ask with the hardcoded fallback question:

```powershell
npm run kg:ask
```

Ask a CLI question:

```powershell
npm run kg:ask -- "What does the Booking screen use?"
```

Build and start the web UI:

```powershell
npm run kg:web
```

The web server defaults to:

```text
http://localhost:3000
```

Override the port with `KG_WEB_PORT` or `PORT`.

Set or change the admin panel password (see Admin Panel):

```powershell
npm run kg:admin:password
```

Build `dist/`, for a machine where `npm install` is not possible (see Run without npm install):

```powershell
npm run build:dist
```

To rebuild only the browser bundle:

```powershell
npm run kg:web:build
```

Use a provider override for a single CLI run:

```powershell
npm run kg:ask -- --provider ollama "What does the Booking screen use?"
```

Use the custom HTTP (bridge) provider. It is meant for networks where the LLM API must be reached through a local relay: MindMesh POSTs to `endpoint`, and the relay forwards the call to `bridgedEndpoint`. `subProvider` selects the request/response format (`gemini` or `openai`):

```json
{
  "llm": {
    "provider": "custom",
    "custom": {
      "subProvider": "openai",
      "openai": {
        "endpoint": "http://localhost:3001/llm",
        "bridgedEndpoint": "https://api.example.com/v1/chat/completions",
        "apiKey": "{{CUSTOM_LLM_API_KEY}}",
        "model": "model-name"
      }
    }
  }
}
```

```powershell
npm run kg:test-llm -- --provider custom
```

The relay receives `{ endpoint, method, headers, body }`: `endpoint` is `bridgedEndpoint`, the headers carry the API key (`Authorization: Bearer` for `openai`, `X-goog-api-key` for `gemini`), and `body` is an OpenAI chat-completions request (`model`, system + user messages) or a Gemini `contents` request (system prompt and prompt joined into one text part). The relay returns the provider's JSON response; MindMesh reads `choices[0].message.content` (`openai`) or the first non-thought text part of `candidates[0]` (`gemini`). A plain-string response is also accepted. `config.example.json` contains ready-to-edit `openai` and `gemini` blocks.

Use the hub provider (an OpenAI-compatible chat-completions proxy):

```json
{
  "llm": {
    "provider": "hub",
    "hub": {
      "baseUrl": "https://your-hub-proxy.example.com",
      "apiKey": "{{HUB_LLM_API_KEY}}",
      "model": "gpt-4.1-nano"
    }
  }
}
```

```json
{
  "HUB_LLM_API_KEY": "your-hub-key"
}
```

```powershell
npm run kg:test-llm
```

The hub provider calls an OpenAI-compatible `/v1/chat/completions` endpoint and always converts the response to plain text before ASK or INGEST consumes it.

Use Gemini embeddings, the default, with the same Gemini API key:

```json
{
  "embedding": {
    "provider": "gemini",
    "gemini": {
      "apiKey": "{{GEMINI_API_KEY}}",
      "model": "gemini-embedding-001",
      "outputDimensionality": 768
    }
  }
}
```

Use Chroma's default embedding behavior instead:

```json
{
  "embedding": {
    "provider": "chroma"
  }
}
```

Use hub embeddings:

```json
{
  "embedding": {
    "provider": "hub",
    "hub": {
      "baseUrl": "{{HUB_EMBEDDING_BASE_URL}}",
      "apiKey": "{{HUB_EMBEDDING_API_KEY}}",
      "model": "embeddings",
      "encodingFormat": "float",
      "dimensions": 512,
      "batchSize": 64
    }
  }
}
```

## Input Handling

`readInput()` returns `{ text, options, source }`.

Priority order:

1. `--file` or `-f`: reads and trims the file contents.
2. Positional CLI text: joins all remaining args with spaces.
3. `--interactive` or `-i`: prompts on stdin.
4. Fallback text/question supplied by the caller.

`--provider <name>` is parsed by the shared input helper and passed only to the LLM provider factory. `--scope <scope>` (`bu:roofing` or `bu:roofing;module:warranty`) sets the ingest scope (`kg:ingest`) or the scope filter (`kg:ask`).

## Graph Extraction Contract

The ingestion pipeline now uses a single, custom line-oriented extraction format. Extraction prompt files are templates. Ingestion renders `{{GRAPH_SCHEMA}}`, `{{FIELD_GUIDANCE}}`, `{{EXISTING_GRAPH_CONTEXT}}`, `{{SCOPE_GUIDANCE}}` (the schema's domain scope rules, see Scope), `{{PROJECT_GUIDANCE}}` (the schema's project description, see Project guidance), `{{INGEST_SCOPE}}` (the selected scope, see Scope), `{{USER_INPUT}}`, and `{{REVIEWER_REVISION}}` into the custom extraction prompt before calling the LLM. `{{REVIEWER_REVISION}}` is empty for normal ingestion; when a HITL proposal is regenerated it holds the reviewer notes and the previous proposal (see HITL Regeneration). Existing graph context is retrieved from Chroma and expanded through Neo4j; pending HITL context is also retrieved from the Chroma HITL collection. Both context sources are intended for identity resolution, node-name reuse, disambiguation, and avoiding duplicate facts. New graph facts should still come from `{{USER_INPUT}}`.

Records are one-per-line using `|` as an unescaped field separator. To include special characters inside a field you must use backslash escapes: `\n` for newline, `\r` for carriage return, `\t` for tab, `\|` for a literal pipe, and `\\` for a literal backslash. The parser decodes these escapes into their runtime characters.

The custom extraction prompt asks the model to wrap records in explicit demarcators. The parser consumes only the text inside the first delimited block when present, so extra model commentary outside the block is ignored:

```text
<start#$#$>
NODE|name|label|type|description|scope
RELATION|source_name|target_name|relation|information|description|scope
NODE_CREATE|name|label|type|description|scope|metadata
NODE_UPDATE|name|label|type|description|scope|metadata
NODE_DELETE|name|metadata
RELATION_CREATE|source_name|target_name|relation|information|description|scope|metadata
RELATION_UPDATE|source_name|target_name|relation|information|description|scope|metadata
RELATION_DELETE|source_name|target_name|relation|metadata
NODE_TYPE_SUGGESTION|type_name|description|reason
RELATION_TYPE_SUGGESTION|relation_name|description|reason
</end#$#$>
```

Example:

```text
<start#$#$>
NODE|roofing_booking_screen|Booking Screen|screen|Screen that captures service visit bookings.|bu:roofing
NODE|permit_api|Permit API|api|API used to verify permit details.|
RELATION|roofing_booking_screen|permit_api|uses|during permit verification|Triggered during permit verification.|
</end#$#$>
```

A relation endpoint is either a node created in the same output or an existing node referenced by its exact name. The prompt tells the model not to emit `NODE_UPDATE` for an existing endpoint unless the input adds or changes information about it, so a relation on its own never rewrites an existing node's type or label. Nodes that exist only in pending HITL context still get a `NODE_UPDATE` record, because they are not in the graph yet.

`scope` is a list of `dimension:values` groups (`bu:roofing`, `bu:electrical,roofing;module:warranty`; empty for none), always the field before `metadata` (see Scope). There is no compatibility with the older format without the scope column.

The trailing `metadata` field only carries HITL review signals (`AMBIGUITY:<reason>` or `CONTRADICTION:<reason>`). It exists only inside proposals, where it drives review-signal counts, filters and badges, and is never persisted to the graph or Chroma when a proposal is applied.

For relationships, `sourceName`, `relation`, and `targetName` already express the core fact. `information` should contain only extra qualifiers such as conditions, timing, scope, state, or reason; leave it empty when it would merely repeat the relation. `description` is reserved for longer source-backed explanation. Node descriptions should add useful context or disambiguation, not restate the label/type.

Other names the input uses for a node (an abbreviation, an old name, another team's word) go into its description as the last sentence, in one fixed form: `Also called: intake form, job request screen.` The search by words then finds the node by any of them. The prompt tells the model to keep the stored names when it rewrites a description, never to invent one, and not to create a second node for another name. There is no aliases field, and MindMesh does not check the sentence.

`extractCustomGraph()` accepts raw, fenced, or demarcated custom graph records. When demarcators are present, text outside them is ignored; otherwise it falls back to parsing the full response. It ignores blank/header lines, captures schema suggestion records, and supports create/update/delete operation records. Unparseable text yields an empty graph rather than an error, so callers that overwrite data (HITL regeneration) check for zero records themselves.

`normalizeGraphPayload()` then:

- Converts node names, node types, and relation names to lowercase snake case.
- Enforces the loaded graph schema when one is supplied.
- Preserves unknown node or relationship types as schema violations so HITL can review the exact model output, and records them as implicit type suggestions in the payload (not in the schema file).
- Treats a blank node type or relationship type as a schema violation. There are no fallback types.
- Blocks graph application while schema violations are present.
- Creates node IDs as `node:<name>` when no ID is provided.
- Never creates nodes for relation endpoints. An endpoint without a node record in the payload is a reference to an existing node (see the graph check below).
- Creates relationship IDs as `rel:<12-char-sha1>` when no ID is provided.
- Defaults missing descriptions to empty strings.
- Preserves empty relation `information` instead of generating redundant relation text.
- Carries node/relation create, update, and delete operations into HITL or graph application.
- Returns `schemaSuggestions`, `schemaWarnings`, and `schemaViolations` for CLI/API visibility and HITL schema approval.

`resolveGraphPayload()` then checks the normalized payload against the graph. It runs when a proposal is stored (ingest, MCP `submit_ingest`, regeneration, manual web edits) and again inside `GraphWriteService.applyPayload()`, so every graph apply (auto mode, MCP auto mode, HITL approval) passes it against the current graph:

- Every relation endpoint must have a node record in the same payload or already exist in the graph. Otherwise the relation is a `relationEndpoint` violation: auto mode stores a proposal instead, and approval fails until the reviewer adds the node or fixes the name. An endpoint deleted by the same payload is also a violation.
- An endpoint that already exists and has no node record is only referenced; its type, label, and description are never written.
- `NODE_CREATE` for a node that already exists is applied as `NODE_UPDATE` and gets an `AMBIGUITY:` review signal asking the reviewer to confirm it is the same entity.
- When the check changes a proposal (a converted create, or a flagged endpoint), the stored proposal text is rewritten from the checked payload so the HITL card shows the change.

## Graph Storage

The graph is in Neo4j or in one SQLite file (`graph.provider`). Both follow the same rules, checked by one set of tests, so ids, writes, walks, paths, search and backups work the same. Choose Neo4j for its query language and tools, SQLite when there is no database server. What differs with SQLite:

- There is no Cypher: no MCP `query_cypher`, and no Cypher in the admin query console.
- The search by words finds the same records, but their order can differ a little, because Lucene (Neo4j) and FTS5 (SQLite) calculate BM25 slightly differently.
- One file holds one graph. For separate projects, use a separate copy of the repository with its own `config.json` and `data/` folder.

Measured with 5,000 nodes and 10,000 relations in SQLite (12 MB): a search takes 1 ms for 5 words, 35 ms for 500 and about 0.3 s for 5,000; a walk of four hops from five nodes 30 ms; saving five nodes 6 ms.

### In Neo4j

Nodes use label `KnowledgeNode`.

Node properties:

- `id`
- `label`
- `name`
- `type`
- `description`
- `scope` (list of `dimension:value` strings; absent when unscoped)
- `createdAt`
- `updatedAt`

Relationships use type `RELATES_TO`.

Relationship properties:

- `id`
- `sourceId`
- `targetId`
- `relation`
- `information`
- `description`
- `scope` (list of `dimension:value` strings; absent when unscoped)
- `createdAt`
- `updatedAt`

Nodes and relationships also carry two derived properties, `searchNames` and `searchText`, which only the full-text indexes read (see Search). They are written in the transaction that writes the record, computed from the record as stored, and are left out of every node and relation MindMesh returns, backups included.

The `type` and `relation` properties carry the semantic type; Neo4j labels and relationship types are fixed (`KnowledgeNode`, `RELATES_TO`) so schema types can change without database migrations. The configured database is `graph.neo4j.database` (the default database is used when it is `neo4j`).

### In SQLite

| Table | Holds |
|---|---|
| `nodes` | One row per node: `id`, `name`, `label`, `type`, `description`, `scope` (a JSON list), `created_at`, `updated_at` |
| `relations` | One row per relation: `id`, `source_id`, `target_id`, `relation`, `information`, `description`, `scope`, `created_at`, `updated_at` |
| `node_words`, `relation_words` | The word index (FTS5): the split words of each record, written in the transaction that writes the record. Missing with `search.bm25: false` |

The endpoints of a relation are foreign keys: a relation without both nodes cannot be stored, and deleting a node deletes its relations. The tables are created and updated by numbered steps (`GRAPH_MIGRATIONS` in `src/adapters/sqlite/migrations.ts`). The web server and the MCP server can use the file at the same time.

### Identity and uniqueness

MindMesh uses its own `id` property, never an id of the database (Neo4j's element id, SQLite's rowid). The same `id` is the record id in Chroma, so no cross-reference field is needed.

- Node ids are `node:<name>`, derived from the snake_case name. New nodes of a type with a `namePrefix` must have names starting with it (see Graph Schema > Node name prefixes).
- Relationship ids are `rel:<12-char-sha1>` of `sourceId:relation:targetId`.
- Uniqueness is enforced by the database: in SQLite `id` is the primary key; in Neo4j by constraints that the graph store creates once per process before its first write or search by words: `knowledge_node_id` (unique `KnowledgeNode.id`) and `relates_to_id` (unique `RELATES_TO.id`). Both are created on demand (`IF NOT EXISTS`), not by `npm run kg:test-db`. On a server older than 5.23 that first call fails with a clear version error.
- The name of a node that already exists is permanent, because it is part of the id. The web/HITL update routes reject a different name and the UI shows the Name field read-only; the label can always be changed. Nodes that exist only in a pending proposal can still be renamed.
- Editing a relation directly in the HITL workspace recomputes its id from the new source, relation, and target; if the id changes, the old relation and its vector are deleted. Relation updates submitted as proposals become a delete of the old relation plus a create of the new one.

### Write behavior

`applyGraph()` applies a whole payload in one transaction, in this order: relation deletes, node deletes, node upserts, relation upserts. Either all of it is committed or none of it. Deletes of items that are already gone are no-ops, so applying the same payload again is safe. Upserts go by node `id` and relationship `id`. Re-ingesting the same normalized fact updates properties and preserves `createdAt`. In this path an empty `description` (and empty relation `information`, and an empty `scope`) keeps the stored value instead of clearing it; a non-empty `scope` replaces only the dimensions it states, so passing mentions do not wipe existing text. `label`, `name`, and `type` are always overwritten. Direct HITL edits (`upsertNode()`, `upsertRelation()`) set fields exactly as submitted, so clearing a description is done through the edit form.

`applyGraph()` returns the nodes and relationships as stored, plus the deleted node and relation ids, and the vector index is built from that result. Ingestion and `kg:reindex-vectors` therefore produce identical vector documents. Endpoints are checked before apply; if one disappears in the meantime, `applyGraph()` fails with status 409 and rolls back the whole transaction, including its deletes.

Chroma cannot join the graph store's transaction, so `GraphWriteService` syncs vectors after the commit (for payloads and for direct reviewer edits). Relation vectors of deleted nodes are removed by their stored `sourceId`/`targetId` (`deleteRelationsForNodes()`), so a retry also cleans them. If the sync fails, the request fails with status 503 and code `VECTOR_SYNC_FAILED`, and the message (shown in the UI, not replaced by the generic server error) says the graph was saved. A HITL proposal stays pending, so approving again re-syncs; for `auto` ingest or MCP, run `npm run kg:reindex-vectors`.

A direct relation edit that changes the relation id (`upsertRelation(relation, { replaceId })`) deletes the old relation and writes the new one in one transaction, keeping the earliest `createdAt`; if the write fails, the old relation is kept.

Graph deletes are supported by normalized `nodeDeletes` and `relationDeletes`. Direct node/relation CRUD helpers are used by the web and HITL review flows and keep vector documents synchronized through the server layer.

`expandFromNodes(nodeIds, depth, options)` expands breadth-first from the entry nodes, one query per hop, so the cost follows the size of the neighbourhood rather than the number of paths. It returns every node within `depth` hops (with its hop `distance`) and every relation traversed. Depth is clamped to `0..8` and at most 2000 nodes are returned. `options` (used by `explore_graph`) set `direction`, `relationTypes`, `nodeTypes`, and `limit`. The default configured depth is `4`. The graph store also creates indexes on node `type` and relation `relation`, and the full-text indexes, with its constraints.

`getGraphPreview(limit)` returns the newest capped full graph for the web UI. The default UI limit is `150`; the server clamps API limits to `1..500`. Relationships are included only when both endpoints are in the selected node set.

## Chroma Schema

Default collections:

- `kg_nodes`
- `kg_relationships`
- `kg_proposals` (`vector.chroma.proposalCollection`; optional, this is its default. It was `hitlCollection` / `fleeting_notes_hitl` before 2026-12-25, from when the collection held the proposals themselves. The old key is ignored and the old collection is no longer used; the admin overview lists it with the role `other`. Run Reindex once to fill `kg_proposals`. The old collection is harmless; to remove it, use `npm run kg:clear-chroma -- --yes --reset` (when the server allows reset) and Reindex, since everything in Chroma can be rebuilt.)

Node documents concatenate:

```text
label
name
type
description
```

Node metadata:

- `kind: "node"`
- `label`
- `name`
- `type`
- `description`
- `scope` (text, `bu:electrical,roofing;module:warranty`), one `scoped:<dimension>` flag per dimension declared in the schema (false when the item states no value for it), and one flag per entry (`scope:bu:roofing: true`), because Chroma metadata holds no lists and a filter cannot match a missing key. Chroma's upsert merges metadata keys, so an upsert sets the flags of entries and dimensions no longer in the scope to `false`. Scope filters query these flags; vectors written before a dimension was declared have no flag for it and are missed by filters on it until `npm run kg:reindex-vectors`.

Relationship documents concatenate:

```text
relation
information
description
source:<sourceId>
target:<targetId>
```

Relationship metadata:

- `kind: "relation"`
- `sourceId`
- `targetId`
- `relation`
- `information`
- `description`
- the same scope fields as nodes

Node and relationship vectors share their ids with the graph and are derived from it; `npm run kg:reindex-vectors` rebuilds them (see Commands).

`kg_proposals` is the proposal index: one entry per pending proposal, with the proposal's id. HITL proposals themselves live in the app data store (see Proposal Storage); the index only finds them by meaning and is rebuilt from the app data store by `npm run kg:reindex-vectors`. The document is `proposalDocument()`: status, author, source, ingest scope and creation time, the original input, and the proposed records. Metadata: `kind: "hitl_ingestion"` and `scope` (the ingest scope).

When `embedding.provider` is `gemini`, the app sends document/query text to Gemini, stores explicit embeddings in Chroma, and queries with explicit query embeddings. This avoids Chroma's JavaScript default embedding function and its Hugging Face model download.

Ask and ingestion query only `kg_nodes`; `kg_relationships` serves MCP `search_relations`. The proposal index is queried separately when ingestion needs pending context or Ask opts into unverified knowledge.

## Search

Every search over approved nodes, approved relations and pending proposals runs two searches side by side and merges them:

| | By words (BM25) | By meaning (vectors) |
|---|---|---|
| Nodes, relations | Neo4j full-text indexes `knowledge_node_text`, `relates_to_text`; or SQLite FTS5 tables `node_words`, `relation_words` | Chroma `kg_nodes`, `kg_relationships` |
| Pending proposals | SQLite FTS5 table `proposal_words` | Chroma `kg_proposals` |

Each store has one fixed search job; no setting chooses between stores, but each search can be switched off (see Switches). The words are searched in the store that owns the text, in an index that changes in the same transaction as the data, so there is nothing to reindex. The search by words finds exact names, API and field names, error codes and `Also called:` names; the search by meaning finds what is described in other words. `GraphSearch` (`src/core/search/graphSearch.ts`) serves Ask, ingestion and the MCP tools; `ProposalStorage.search()` does the same for proposals. A search that is switched on must answer: when it fails (for example because Chroma is not running), the request fails.

**Switches.** `search.bm25` and `search.vector` (both `true`) say which searches run. A change needs a restart.

- `search.vector: false`: MindMesh runs without a vector database and without an embedding model. Chroma is never contacted, also not when saving, and the `vector` and `embedding` settings are not needed. The admin panel hides what checks, rebuilds or deletes vectors (their API routes and `npm run kg:reindex-vectors` refuse with the reason). After switching it back on, run Reindex once: what was saved meanwhile has no vectors.
- `search.bm25: false`: neither Neo4j nor SQLite is searched by words, and SQLite's FTS5 is not used, so MindMesh also runs on a Node version without it (Node 23; with `true` it stops at start and says so). Nothing to do after switching it back on: what SQLite saved meanwhile is indexed at the next start, and Neo4j's words of nodes and relations are always kept.
- Both `false`: MindMesh refuses to start. Ask would find nothing, and ingest would not see the existing nodes and create duplicates.

The MCP server tells the agent which searches run, in its instructions and tool descriptions: without vectors it has to search again with other words, without BM25 an exact code can be missed.

**Words.** `src/shared/searchWords.ts` splits both the stored text and the query, so no store's own splitting decides what is found. Text is cut at every character that is not a letter, digit or underscore. A name is searched whole and in parts, in lower case; parts are cut at underscores, before a capital that follows a small letter or digit, and where a run of capitals ends (`HTTPServer`). So `AccountHelper` and `apex_account_helper` are both found by "account helper", and `Invoice__c.Status__c` by `Status__c`. No part is a single letter: at the start of a name it stays with the next part (`OAuthToken`: oauth, token), elsewhere it is dropped; single digits stay. A name with no such sign (`accounthelper`) cannot be cut. Common English words are left out of a query unless it has no others. Nothing in a query is read as query syntax. Word endings are not handled: "duplicates" does not find "duplicate" by words.

- Two texts of each record are indexed, the same in both graph stores (`src/core/contracts/searchTexts.ts`). A node's names are its label and name, its text the description. A relation's names are those of both endpoints and the relation type, its text the information and description. A match in the names counts `search.nameWeight` times. Neo4j keeps their words in the properties `searchNames` and `searchText`, SQLite in the columns `names` and `words` of its word tables.
- In Neo4j, records written before the full-text indexes existed get the two properties once, when the graph store creates its indexes. A description edited directly in the database does not update them; edit through MindMesh.
- A proposal's row in `proposal_words` holds the words of its input and records. It is written in the same transaction as the proposal, and every start indexes what is missing or outdated. The SQLite graph store does the same.
- A long query (Neo4j refuses more than 1,024 terms) is sent to Neo4j as several queries of 400 words in one Cypher call, and their scores are added up, which gives the same result as one query; SQLite takes it as one. A whole document can be searched.

**Merge** (`src/core/search/rankFusion.ts`). Only ranks are used, because the scores of the two searches are not comparable.

1. The first result of each search is always kept, so an exact name that only one search finds is not pushed out.
2. Results that both searches found come next.
3. `search.bm25Share` divides the places that are left between the results only one search found. With 15 places, nothing found by both and a share of 0.6, the search by words gets 9 and the search by meaning 6. Places one search cannot fill go to the other.

The order is reciprocal rank fusion: a result scores `1 / (search.rrfK + rank)` in each list that has it, and the sum decides.

The search by meaning reads only the start of a long text with the default embedding model (`docs/knownIssues.md`); the search by words reads all of it. The search box of the web UI does not use this search: it matches the typed text as it is (`GET /api/nodes/search`; the same match as MCP `search_nodes` with `match: "text"`).

## Proposal Storage

HITL proposals live in the app data store (SQLite, `appData` in the config), one row per proposal in the `proposals` table: id, status, author (`user_name`), source, ingest scope, creation time, the original input, the pipe-delimited records (`llm_response`), the list counts (proposed node/relation upserts, deletes, schema suggestions, ambiguity and contradiction signals), and:

- `reviewer_notes`: the latest reviewer notes, saved from the HITL UI or by an agent.
- `regenerated`, `regenerated_by`, `regenerated_at`, `regeneration_origin` (`ui` or `agent`): set when the proposal was regenerated. The proposal is overwritten and no history is kept.

Approving or rejecting a proposal deletes its row. A change to a proposal (reviewer notes, a regeneration) is saved only while the proposal is still pending: the update and the check are one SQL statement. A change that arrives after the proposal was approved or rejected (another tab, an agent, or a regeneration that was still waiting for the model) fails with `PROPOSAL_NOT_PENDING` (409, "Proposal <id> is no longer pending, so the change was not saved. Refresh the list.") and does not bring the proposal back.

`ProposalStorage` (`src/core/proposals/proposalStorage.ts`) is the only code that writes proposals (`test/writeGate.test.ts` enforces it). A create, update or delete writes the row first and then the proposal index. A proposal change always wins: when only the index step fails, the change is kept and the request still succeeds, with a warning on stderr that names `npm run kg:reindex-vectors`. A new or changed proposal also carries it as `hitlNote.indexWarning` in the web response (`warning` in MCP `submit_ingest`), so nobody resubmits and stores it twice; until the next reindex, that proposal is in the review lists and found by its words, but not by meaning. An approve or reject whose index cleanup fails still succeeds. Only the admin wipe of the proposal index (**Delete graph vectors**) fails with `PROPOSAL_INDEX_SYNC_FAILED` (503) when Chroma refuses. Search (ingestion's pending context, Ask's unverified knowledge, MCP `search_proposals`) looks by words in the app data store and by meaning in the index, merges both lists (see Search) and reads the proposals from the app data store. It asks each search for four times as many ids as it needs, because the scope filter and stale entries drop some. The words come from the original input and the records, kept in the FTS5 table `proposal_words` (see Search). An index entry with no row behind it (left by a failed index delete, or from before the app data store) is skipped and deleted from the index. With a scope filter, search keeps proposals whose ingest scope matches it like a node scope (a dimension the proposal does not name matches). Lists are sorted by creation time across all pending proposals before the page is cut.

Proposals that were stored in Chroma before the app data store existed are not moved; they disappear from the lists.

HITL note ids look like `hitl:<base36-time>:<12 hex>`. The HITL UI also shows a short reference made of `#` plus the first 6 hex characters (e.g. `#d964db`), and the MCP tools accept it in place of the full id when it matches exactly one pending note.

## Ingestion Context Flow

`HitlService.ingestText({ text, source, userName, scope })` runs `IngestionService.ingestText()`, which performs retrieval-augmented extraction and then hands the prepared payload to `HitlService.submit()`:

1. Search the approved nodes with the whole text, by words and by meaning (see Search), and keep `ingestion.contextTopK`. The ingest scope does not filter retrieval (see Scope).
2. Expand the graph from returned node IDs with `ingestion.contextDepth`.
3. Search pending HITL proposals the same way (`ingestion.contextProposalTopK`), add the `ingestion.contextRecentProposals` newest ones, and parse their proposed mutations as unverified pending context.
4. Format approved graph and pending HITL context as human-readable node/fact lists while preserving exact `node:*` IDs.
5. Render the extraction prompt template with schema, existing graph context, the ingest scope, and new user input.
6. Ask the selected LLM to extract graph records from the new input while using existing/pending context for identity resolution only.
7. Prepare the response (`prepareExtraction()`): reconcile creates for pending nodes into updates, normalize it into upserts, deletes, suggestions, warnings, and violations, and check it against the graph. MCP `submit_ingest` prepares an agent's records the same way.
8. `HitlService.submit()` stores a pending HITL proposal when `ingestion.mode` is `hitl` or `reviewReasons()` finds a reason (see Graph Schema); otherwise `GraphWriteService` applies the mutations and syncs Chroma vectors.

## HITL Regeneration

A reviewer can regenerate a pending proposal with instructions instead of editing it row by row. Both entry points share `IngestionService.buildHitlRegenerationPrompt()` and `HitlService.storeRegeneration()`:

- Web UI: reviewer notes + **Regenerate** call `POST /api/hitl/notes/:id/regenerate`, which runs the server's configured LLM (`HitlService.regenerate()`).
- MCP: `get_regenerate_prompt` and `submit_regeneration`, where the calling agent does the reasoning.

Behavior:

1. The original user input is extracted again with the normal extraction prompt plus the `{{REVIEWER_REVISION}}` section (`formatReviewerRevision()` in `src/core/prompts/promptRegistry.ts`). That section contains the reviewer notes as top-priority instructions and the previous proposal as the baseline to keep unless the notes ask for a change. The web UI sends the current draft, including unsaved manual edits, as that baseline.
2. Graph context is retrieved again, with this note excluded from the pending HITL context; the prompt names the proposal's stored ingest scope. Otherwise its own previous creates would be reconciled into updates.
3. The response must contain at least one record. The parser returns an empty graph for unparseable text, so an empty result is rejected and the proposal is left unchanged.
4. The proposal is overwritten (no history), counts are recomputed, the notes are saved, and the regeneration fields are set. The original submitter and creation time are kept, and the proposal stays pending for approval.

If ingestion context config is omitted, `contextTopK` and `contextDepth` fall back to the configured RAG `topK` and `depth` (the other context numbers have their own defaults, see Configuration). `contextDepth: 1` is recommended to keep extraction grounded and avoid context noise.

## RAG Flow

`HybridRagService.answer({ query, source, scope })` performs (with `scope`, steps 3, 5, and 6 use the scope filter; see Scope). Steps 1 to 7 are `retrieveContext()`, which MCP `search_context` calls on its own:

1. Normalize optional browser-session memory messages.
2. Build a retrieval query from the current question plus recent memory. There is no LLM query rewriting (it would need an extra LLM call, which the MCP path cannot make).
3. Search the approved nodes by words and by meaning (see Search) and keep `rag.topK`.
4. Use returned node IDs as entry points.
5. Expand the graph from those entry points to configured `depth`.
6. Optionally search pending HITL proposals (`rag.proposalTopK`) as unverified knowledge.
7. Format graph context as compact node and relation lists.
8. Ask the selected LLM to answer using verified graph context, with chat memory only for follow-up reference resolution.

The result object includes:

- `answer`
- `entryNodes` (`id`, `metadata`, `distance`, `matchedBy`)
- `graph`
- `context`
- `depth`
- `scope`
- `sessionId`
- `retrievalQuery`
- `unverifiedNotes`

## Web UI

The web UI is a dependency-light Preact app. It is bundled to static assets and served by Express from `src/apps/web`.

Routes:

- `/`: main graph/chat workspace.
- `/hitl`: human review workspace.
- `/schema`: graph schema editor.
- `/jobs`: graph job workspace.
- `/admin`: password-protected admin panel (see Admin Panel).

Layout and behavior:

- Desktop: the graph preview and the side panel are split by a draggable divider (keyboard-resizable, snaps closed near the edges, double-click resets). The side panel starts at 25% of the width on `/` and 40% on `/hitl`, `/jobs`, and `/schema`.
- Mobile: graph preview stacks above the side panel.
- The graph preview renders with NeoVis: pan/zoom, hover focus with a tooltip, click-to-select focus, and compact relationship labels. (A second renderer, Graphology + Sigma, was removed on 2026-12-19.)
- The graph panel includes instant client-side search over the loaded preview and a search of the whole graph on submit. Search results focus a loaded node or fetch its neighborhood.
- The main workspace side panel has **Ask** and **Ingest** tabs, with one set of **Scope** pickers for both when node scopes are on (one select per scope dimension, None plus its values, kept for the browser session): Ask answers from knowledge matching each chosen dimension (see Scope); Ingest sends it as the ingest scope.
- Under the Ask box, **Include unapproved HITL information?** (off by default; sent as `includeUnverifiedKnowledge`) adds the pending proposals closest to the question to the answer prompt, under a separate unverified heading (RAG Flow, step 6).
- Node and relation forms (main page and HITL) have a Scope field with a row of toggles per dimension when that kind of scope is switched on (a text field when the schema declares no dimensions). The graph hover tooltip shows the scope.
- Clicking a node or relation opens a details modal to edit or delete it. The Name field is read-only for nodes that already exist in the graph, because the name is part of the node id; change the label instead.
- Graph action buttons open modals to create nodes and relationships manually. Node and relation forms start with an empty type, which must be filled with a schema type; the Name placeholder shows the name derived from the label, which becomes the permanent id if Name is left empty.
- On `/`, manual node and relationship mutations create HITL proposals. On `/hitl`, reviewer mutations apply directly when schema-valid, or update the open proposal draft when one is selected.
- The HITL workspace previews pending proposals over the approved graph, allows reviewer edits, and applies approved graph/schema mutations.
  - Submission cards show per-operation counts, e.g. `12N (8C 3U 1D) 5R (5C) 2NT 1RT` (N nodes, R relations, NT/RT node/relation type suggestions; C/U/D create/update/delete, zero counts omitted). They are parsed client-side with the same parser as the detail view. Cards also show the short `#ref`, the ingest scope, and Regenerated/Notes tags.
  - The proposal detail is a collapsible tree: Nodes and Relations each split into Create, Update, and Delete; Schema suggestions split into Node types and Relation types; then Review signals.
  - Clicking a node or relation row highlights the item in the graph preview and moves the camera to it (the node, or both endpoints of a relation). Double clicking a row opens the same edit dialog as double clicking the item in the graph; its changes go into the open proposal draft. Items not in the preview show a status message instead.
  - Update and delete rows compare Current against the approved DB version: preview graph items carry an `approved` snapshot because the preview merges the proposal over the DB item.
  - Rows show scope chips; Current vs Proposed shows both scopes (one chip per dimension), or "Scope unchanged" when the record leaves it blank. The preview shows the scope after approval (dimensions a record leaves out keep their stored values).
  - The detail shows the ingest scope and a collapsible Review checklist (names and prefixes, scopes, reuse across units, relations, signals).
  - The detail shows the full proposal id with a copy button, a Reviewer notes box with **Save notes** and **Regenerate** (see HITL Regeneration), and a copy button on the raw piped response for backups before regenerating.
- Direct HITL reviewer graph edits update the graph first and then sync the corresponding Chroma vector documents.
- Node vector documents include label, name, type, and description (scope is vector metadata only). Relationship vector documents include relation, information, description, source ID, and target ID.
- The chat tab supports asking, ingesting text, and ingesting uploaded PDF/DOCX/DOC files.
- Browser chat messages are local UI state. Recent messages can be sent as request memory for follow-up resolution, but they are not persisted server-side.
- Frontend source lives in `src/apps/web`: `app.js` holds the `App` component (state, handlers, routes) and the entry point; components are one per file under `components/` (`common`, `graph`, `chat`, `entity`, `hitl`, `schema`, `jobs`); shared helpers are in `lib/`. `npm run kg:web:build` bundles everything from `app.js` into `app.bundle.js`. The bundle is gitignored; `npm run kg:web` rebuilds it every time it starts the server, so run that (not `node src/apps/api/server.ts` directly) after pulling UI changes.

API endpoints:

- `GET /api/graph?limit=150`: returns `{ nodes, relations, limit }`.
- `GET /api/nodes/search?q=permit&limit=12`: searches all nodes by id, label, name, type, or description.
- `GET /api/nodes/:id/neighborhood?depth=1`: returns a focused graph around a node.
- `GET /api/nodes/:id/relations`: returns relationships attached to a node.
- `POST /api/nodes`: creates a pending HITL node-create proposal. Node routes (here and under `/api/hitl/nodes`) require a type. A create for a node that already exists is stored as an update with an `AMBIGUITY:` signal.
- `PUT /api/nodes/:id`: creates a pending HITL node-update proposal.
- `DELETE /api/nodes/:id`: creates a pending HITL node-delete proposal.
- `POST /api/relations`: creates a pending HITL relation-create proposal. Relation create/update routes (here and under `/api/hitl/relations`) require a relation type and return 400 unless both endpoints already exist; endpoints accept a node id or a bare node name.
- `PUT /api/relations/:id`: creates a pending HITL relation-update proposal.
- `DELETE /api/relations/:id`: creates a pending HITL relation-delete proposal.
- `POST /api/ask`: accepts `{ "text": "question", "sessionId": "...", "memoryMessages": [], "includeUnverifiedKnowledge": false, "scope": "" }` (`"bu:roofing;module:warranty"` or `{ "bu": "roofing" }`) and returns `{ answer, entryNodes, graph, depth, scope, sessionId }`. An invalid scope is a 400.
- `POST /api/ingest`: accepts multipart `text`, `userName`, `scope` (optional ingest scope, `bu:roofing;module:warranty`), and up to 10 `file`/`files` uploads, or JSON/form text; returns applied or pending HITL graph mutation details.
- `POST /api/jobs/scanner`: runs the scanner job over a selected/random graph neighborhood.
- `POST /api/jobs/nugget`: runs the nugget job over a selected/random graph neighborhood.
- `GET /api/schema`: returns the editable graph schema and its `contentHash`.
- `PUT /api/schema`: saves editable graph schema JSON (`schema` or `rawJson`). `expectedHash` (the loaded `contentHash`) is required: without it 428, a file changed since it was loaded 409, an invalid schema 400.
- `GET /api/hitl/notes`: lists pending HITL notes, each with its counts, review-signal counts, reviewer notes, regeneration fields, one-line previews of the input and the records (`inputPreview`, `llmPreview`, up to 240 characters), and `llmResponse` (used for per-operation card counts), oldest first, plus `total` (all pending notes) and `limit`. When `total` is larger than the page, the HITL list says how many are hidden.
- `GET /api/hitl/notes/:id`: returns one HITL proposal: its counts and review fields, the pipe-delimited `llmResponse`, and `records` (the same proposal parsed into `nodes`, `relations`, `nodeDeletes`, `relationDeletes`, `schemaSuggestions`, `schemaViolations`, `schemaWarnings`). List items carry `records` too.
- `GET /api/hitl/notes/:id/graph`: previews one HITL proposal over graph context.
- `POST /api/hitl/notes/:id/graph`: previews edited HITL proposal text.
- `GET /api/hitl/graph`: returns approved graph overlaid with pending HITL proposals. The preview endpoints also return `schema` and `scopeSettings`, like `/api/graph`. In both preview endpoints, pending items carry `pendingHitl`, `pendingOperation`, `hitlNoteId`, and `approved` (the DB version before the proposal, absent for items not yet in the graph).
- `POST /api/hitl/nodes`, `PUT /api/hitl/nodes/:id`, `DELETE /api/hitl/nodes/:id`: direct reviewer node mutations, or pending proposals when schema validation fails.
- `POST /api/hitl/relations`, `PUT /api/hitl/relations/:id`, `DELETE /api/hitl/relations/:id`: direct reviewer relation mutations, or pending proposals when schema validation fails.
- `PUT /api/hitl/notes/:id/reviewer-notes`: saves reviewer notes on a pending proposal (404 when it does not exist, 409 `PROPOSAL_NOT_PENDING` when it was decided meanwhile).
- `POST /api/hitl/notes/:id/regenerate`: accepts `{ reviewerNotes, llmResponse, reviewedBy }`, re-runs extraction on the original input with the notes and the current draft as baseline, and overwrites the proposal. Fails without changing the note if the LLM output has no records.
- `POST /api/hitl/notes/:id/approve`: validates and applies an edited HITL proposal, merges its approved type suggestions into the schema only after the graph apply succeeds, then removes the pending note.
- `DELETE /api/hitl/notes/:id`: rejects and deletes a HITL proposal.
- Errors return `{ error: "message" }`.

Ingest responses include `triplets` formatted as:

```json
{
  "sourceId": "node:source",
  "sourceLabel": "Source",
  "relation": "uses",
  "targetId": "node:target",
  "targetLabel": "Target",
  "information": "Source uses Target."
}
```

## Provider Interfaces

The contracts are TypeScript interfaces in `src/core/contracts/` (`stores.ts`, `providers.ts`, `records.ts`); each adapter class declares `implements`, and `test/contracts.typecheck.ts` checks at compile time that every adapter fits its contract, signatures included.

LLM providers (`LlmProvider`) only send text and return the model's text:

- `generateText({ systemPrompt, prompt, debugLogger })` returning the response text (`debugLogger` is optional; a provider may log its request to it)
- optionally `verifyConnectivity()`

Core builds the extraction and answer requests, logs the raw response, and parses the extraction records (`src/core/llm/llmRequests.ts`: `extractGraph()` returns `{ graph, rawResponse }`, so the stored HITL proposal is the model's exact output; `generateAnswer()`).

Stores implement the interfaces in `src/core/contracts/stores.ts`, which list every method with its parameters:

- `GraphStore`: the graph, the source of truth (Neo4j or SQLite): writes through `applyGraph()` and the single-record upserts and deletes, reads, expansion, the search by words `textSearchNodes()` / `textSearchRelations()` (required; words in, records best first, type and scope filters applied before the limit), maintenance (`deleteAllKnowledge()`, `restoreGraph()`, `listIds()`, `getDatabaseInfo()`), `close()`.
- `SearchStore` (also exported as `VectorStore`): derived search indexes, all rebuildable (Chroma). The node and relation index, derived from the graph: `upsertGraphIndex()`, `queryNodes()`, `queryRelations()`, the deletes, `listIndexIds()` (admin consistency check), `clearGraphIndex()` (`kg:reindex-vectors`). The proposal index, derived from the app data store: `upsertProposalIndex()`, `deleteProposalIndex()`, `queryProposalIndex(query, topK)` (ids and distances only), `clearProposalIndex()`.
- `AppDataStore` (`src/core/contracts/appData.ts`): the app's own data, the source of truth for it (SQLite): `proposals` (`create()`, which fails on an existing id; `createMany()`, all or none; `update()`, which changes only a pending proposal and returns whether it did; `get()`, `getMany()` in the order of the ids, `list({ status, limit, offset, order })` sorted by `createdAt` then id before the page is cut (`limit` 0 returns all), `textSearch(words, limit)` (required; ids of pending proposals, best first; not called with `search.bm25: false`), `delete()`, `clear()`), `verifyConnectivity()`, `close()`. Later areas (users, spaces) become further members next to `proposals`.

Optional features. A store declares the ones it supports in its `capabilities` property; a feature counts only when it is declared and its methods exist (`src/core/capabilities.ts`). The services expose the result as `capabilities`, and the admin overview (`GET /api/admin/overview`) reports it.

| Capability | Store and methods | Without it |
|---|---|---|
| `cypher` | graph store: `runReadOnlyQuery(cypher, params, { limit, timeoutMs })`, which enforces read-only itself | no MCP `query_cypher`; the admin Cypher console is hidden and `POST /api/admin/query/cypher` answers 501 |
| `paths` | graph store: `findPaths(fromId, toId, { maxDepth, relationTypes, limit })` | no MCP `find_paths` |
| `vectorSearch` | search store: `queryNodes()`; missing only when `search.vector` is `false` (see Search) | the admin consistency check, Reindex and Delete graph vectors are hidden and answer 501 |
| `vectorInspection` | search store: `listCollectionsWithCounts()`, `queryCollections(names, query, topK)` | the admin overview shows no collections, the admin vector match is hidden and `POST /api/admin/query/vector` answers 501 |

Neo4j declares `cypher` and `paths`, SQLite `paths`; Chroma declares `vectorSearch` and `vectorInspection`. The MCP server instructions name only the tools that are registered. The connection checks (`kg:test-db`) also call each store's `smokeTest()`, outside the contracts.

A graph store must guarantee unique node and relation ids and pass `test/helpers/graphStoreContract.ts`: Neo4j creates constraints (`ensureConstraints()`, called before writes and before searches by words), SQLite has primary keys.

To add a provider, create the adapter and update the relevant `providerFactory.ts`. The factories are async and `import()` a provider's module only when it is configured; a provider that needs an npm package loads through `importOptional()` (`src/shared/modules.ts`), which turns a missing package into an install hint. `createMindMesh()` is therefore async.

## Agent Notes

- This is a POC, not a hardened service. Only the SQLite files have schema migrations (Neo4j and Chroma need none), and there is no delete/update reconciliation for removed facts. `npm test` covers the web API, MCP tools and services over in-memory stores; the database and LLM smoke tests need the real services. Known limitations accepted for now are listed in `docs/knownIssues.md`.
- `config.json` may contain local placeholders or local secrets. Inspect `config.example.json` for shape, and keep real replacement values in local-only `config.replacements.json` or another private source.
- Prompt behavior is part of the application contract. Update prompt files and README together when changing extraction or answer semantics.
- The search by meaning depends on the configured embedding implementation. If you switch embedding providers or dimensions, run `npm run kg:reindex-vectors` to rebuild the node and relation collections and the proposal index. With different dimensions, delete the collections first (`npm run kg:clear-chroma -- --yes`); the proposals stay in the app data store.
- The Neo4j relationship type is always `RELATES_TO`; the semantic relation is stored in the `relation` property.
- The fallback ingestion text in `src/apps/cli/ingest.ts` is intentionally large and domain-specific. It is sample data, not a schema definition.

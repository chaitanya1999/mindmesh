# Known Issues

Limitations that are known and accepted for now, for people and coding agents. Each entry says what happens, why it is accepted, and what to do when it matters. Behavior lives in `README.md`; planned fixes with an agreed direction live in `MEMORY_BANK/roadmap.md`; to-dos for the current work live in `MEMORY_BANK/activeContext.md` (Open Follow-Ups). When an issue is fixed, delete its entry.

## Code layout and running

### The repository root is found by folder depth

`PROJECT_ROOT` in `src/core/config.ts` is two folders up from that file (`src/core` -> `src` -> the root). `config.json`, `config.replacements.json` and a relative `appData.sqlite.path` are found from it. If `config.ts` moves to another depth, they all point at the wrong folder. `test/config.test.ts` fails when that happens (it checks that `package.json` sits in `PROJECT_ROOT`); fix the `".."` steps with the move. Searching upward for `package.json` instead was considered and rejected (2026-12-24): a `package.json` in a subfolder would silently stop the search there.

### Running the backend as one bundled file breaks file paths

Several modules locate files from their own location (`import.meta.url`): the repository root above, and the test helpers. Bundling the backend into a single file, or running it from another install layout, changes those locations. The backend runs from its `.ts` sources (no build step), so this matters only if a bundled or packaged backend is ever built; then the root has to be passed in another way (for example as a startup argument).

## Writes that span two stores

### No transaction covers more than one store

Each store is atomic on its own: one Neo4j transaction applies a whole payload, one SQLite transaction writes a restore's proposals, and a schema file write replaces the file in one step. But Neo4j, Chroma, SQLite and the schema file are separate systems, and no transaction spans two of them. An operation that writes to several of them commits each part separately, in a fixed order, and a failure or a crash between two parts leaves the earlier parts done:

| Operation | Order of writes | If a later part fails | Recovery |
|---|---|---|---|
| Graph write (approve, auto ingest, direct edit, restore) | Neo4j, then Chroma vectors | The graph change is kept; the request fails with `VECTOR_SYNC_FAILED` (503) | Admin consistency check and **Repair**, or **Reindex** |
| Proposal create, update, delete | SQLite, then the proposal index | The proposal change is kept; a warning (owner, 2026-12-24) | **Reindex**; search also drops stale entries |
| Approve | Neo4j (and vectors), then the schema file (type suggestions), then SQLite (delete the proposal) | See the next entry | Approve again, or reject |
| Restore | Wipe all, then the schema file, then Neo4j and vectors, then SQLite | The restore stops part way; the stores hold a mix | Restore the same backup again |

The order is chosen so the source of truth is written first and the derived data (vectors, the index) after it, since derived data can always be rebuilt. Making the parts all-or-nothing would need a log of pending work replayed at startup (an outbox) or an undo step per part (a saga), which is out of proportion for this app.

### A crash in the middle of an approve leaves the proposal pending

Approve writes the graph (Neo4j), then merges type suggestions into the schema file, then deletes the proposal (SQLite). If the process stops between the graph write and the delete, the facts are in the graph and the proposal is still in the review list. Approving it again writes the same records again (harmless); rejecting it removes it. Accepted because it is rare, visible and recoverable, and because Neo4j and SQLite cannot share one transaction: making the three steps all-or-nothing needs a log of pending work replayed at startup, which is out of proportion for this app.

## Proposals and the proposal index

### A proposal whose index write failed is not found by meaning until a reindex

A proposal change always wins over the proposal index (owner, 2026-12-24): when the embedding or Chroma step fails, the proposal is kept and the request returns a warning (`hitlNote.indexWarning`, MCP `warning`). The proposal shows in the review lists, and is found by its words, but ingestion's pending context, Ask's unverified knowledge and MCP `search_proposals` cannot find it by meaning until the admin **Reindex** or `npm run kg:reindex-vectors`.

### Proposal searches can delete stale index entries

Search deletes index entries that have no proposal behind them (accepted by the owner, 2026-12-24). So Ask, ingestion context and the MCP read tool `search_proposals` can write to Chroma, though only derived, rebuildable data and never a proposal.

### Approving and rejecting the same proposal at the same time

Approve and reject do not claim the proposal first (accepted by the owner, 2026-12-25, to be fixed with provenance; the design is in `MEMORY_BANK/roadmap.md`, App data store, "Claim before deciding"). One tab cannot do it: the review panel disables Approve and Reject while an action runs. Two tabs, two reviewers, or a reviewer and an agent with `mcp.allowReviewDecisions` can:

- Approve and reject at the same moment: both can succeed. The graph gets the facts although someone rejected them. This is the harmful case; delete the facts by hand if it happens.
- Two approves at the same moment: the same records are written twice. The second write changes nothing that matters (upserts by id), but type suggestions are merged twice (no effect) and the audit trail shows two approvals.
- Two rejects: harmless; deleting a proposal that is already gone is no error.

A change that arrives late (reviewer notes, a regeneration) is already safe: it is refused with 409 `PROPOSAL_NOT_PENDING` and does not bring the proposal back.

### The admin consistency check covers only the graph vectors

It compares Neo4j with the node and relation vectors, not the app data store with the proposal index. Reindex rebuilds the proposal index. Extending the check is planned in MM-025 Maintenance jobs revamp.

### A relation to a node from another pending proposal cannot be approved first

If a relation references a node that exists only in another pending proposal, with no node record in its own payload, approval fails until that other proposal is approved. There is no ordering across proposals.

### The HITL preview does not show `relationEndpoint` violations

They appear as the `AMBIGUITY:` signal on the card and as the approve error.

### `NODE_UPDATE` for a missing node creates it

Operations are not enforced as checks yet (an update could require the node to exist).

### The HITL list has no scope filter in the UI

The API and MCP have one.

## The app data store file

### Keep the SQLite file on a local disk, outside synced folders

The web server and the MCP server use the file at the same time in WAL mode (write-ahead log): a write first goes to `mindmesh.db-wal` beside the database and is folded into `mindmesh.db` later, and the processes coordinate through a shared-memory file (`mindmesh.db-shm`) and file locks. Network drives do not provide that shared memory and lock reliably, and sync tools (OneDrive, Dropbox, Google Drive) copy the three files at different moments, so a synced copy can miss recent writes or be damaged. Keep `appData.sqlite.path` on a local disk outside a synced folder (the default `data/appdata/mindmesh.db` is fine when the repository is). Back up with the admin backup, or copy all three files while no MindMesh process runs.

## Search and Ask

### Long chats make the web UI's Ask search badly

Ask puts the last 6 chat messages, answers included, in front of the question and searches with all of it (the messages only, without labels such as "User:"). Old answers drown the question, and after about two long answers it is cut off entirely (next entry), so the search ignores what was asked. Measured 2026-12-27 with the default embedding model on made-up text: the similarity between a question and its matching node fell from 0.92 without history to 0.30 after three 700-character answers; after two 1,500-character answers, two unrelated questions gave the same embedding. MCP and the CLI send no history and are not affected.

Accepted by the owner (2026-12-27) because MindMesh is used through MCP for now. The fix is planned as stage 1 of MM-034 Agentic Ask on the server. Until then, refresh the page before a new topic (that clears the history), or set `rag.memory.enabled` to `false`; follow-up questions must then stand on their own.

### The default embedding model reads only the start of a long text

With `embedding.provider` `chroma`, texts are embedded by `all-MiniLM-L6-v2`, which reads at most 512 tokens (measured: nothing after 400 to 500 plain English words; fewer with technical names) and ignores the rest without an error. This affects:

- Ingest, also over MCP (`get_ingest_prompt`): the search by meaning for existing nodes and proposals sees only the start of a longer text. The model that extracts still gets the whole text.
- Long node and relation descriptions, and proposals with a long input: only their start can be found by meaning.

The search by words (README, Search) reads the whole text, so an existing node is still found when the text uses its name, a code or an `Also called:` name. What stays missing: a node that a later part of a long text only describes in other words. Accepted for now (owner, 2026-12-27); a better solution is MM-035 Long texts beyond the embedding token limit. Until then, ingest long texts in parts when that matters.

### A Neo4j login that may only read cannot search

The search by words needs two full-text indexes, and the Neo4j store creates them, with its constraints, before the first search or write of a process. With a login that may not create indexes, or while duplicate ids keep a constraint from being created, searching fails, not only saving. Accepted (owner, 2026-12-28): saving fails in the same cases, so the setup has to be repaired anyway. It would matter for a login that is meant to only read.

### The search by words does not know word endings

"duplicates" does not find "duplicate" by words; the search by meaning usually does. It matters more when MindMesh runs without vectors (`search.vector: false`, MM-009 SQLite lite store).

## Vectors and scope

### Vectors written before a scope dimension was declared miss filters on it

They have no `scoped:<dimension>` flag, so scope filters on that dimension skip them. Run `npm run kg:reindex-vectors` after adding a dimension or restoring old data.

## Admin panel and backups

### Admin sessions are in memory, and plain HTTP is unencrypted

A server restart logs everyone out. Over plain HTTP the password and the session cookie travel unencrypted; use the admin panel from another machine only on a trusted network or behind HTTPS.

### Backups from before 2026-11-19 cannot be restored

They are version 1 (no schema). Download a new backup.

# Known Issues

Limitations that are known and accepted for now, for people and coding agents. Each entry says what happens, why it is accepted, and what to do when it matters. Behavior lives in `README.md`; planned fixes with an agreed direction live in `MEMORY_BANK/roadmap.md`; to-dos for the current work live in `MEMORY_BANK/activeContext.md` (Open Follow-Ups). When an issue is fixed, delete its entry.

## Code layout and running

### The repository root is found by folder depth

`PROJECT_ROOT` in `src/core/config.ts` is two folders up from that file (`src/core` -> `src` -> the root). `config.json`, `config.replacements.json` and a relative `appData.sqlite.path` are found from it. If `config.ts` moves to another depth, they all point at the wrong folder. `test/config.test.ts` fails when that happens (it checks that `package.json` sits in `PROJECT_ROOT`); fix the `".."` steps with the move. Searching upward for `package.json` instead was considered and rejected (2026-12-24): a `package.json` in a subfolder would silently stop the search there.

### Running the backend as one bundled file breaks file paths

Several modules locate files from their own location (`import.meta.url`): the repository root above, and the test helpers. Bundling the backend into a single file, or running it from another install layout, changes those locations. The backend runs from its `.ts` sources (no build step), so this matters only if a bundled or packaged backend is ever built; then the root has to be passed in another way (for example as a startup argument).

## Proposals and the proposal index

### A proposal whose index write failed is not found by meaning until a reindex

A proposal change always wins over the proposal index (owner, 2026-12-24): when the embedding or Chroma step fails, the proposal is kept and the request returns a warning (`hitlNote.indexWarning`, MCP `warning`). The proposal shows in the review lists, but ingestion's pending context, Ask's unverified knowledge and MCP `search_proposals` miss it until the admin **Reindex** or `npm run kg:reindex-vectors`.

### Proposal searches can delete stale index entries

Search deletes index entries that have no proposal behind them (accepted by the owner, 2026-12-24). So Ask, ingestion context and the MCP read tool `search_proposals` can write to Chroma, though only derived, rebuildable data and never a proposal.

### The admin consistency check covers only the graph vectors

It compares Neo4j with the node and relation vectors, not the app data store with the proposal index. Reindex rebuilds the proposal index.

### A relation to a node from another pending proposal cannot be approved first

If a relation references a node that exists only in another pending proposal, with no node record in its own payload, approval fails until that other proposal is approved. There is no ordering across proposals.

### The HITL preview does not show `relationEndpoint` violations

They appear as the `AMBIGUITY:` signal on the card and as the approve error.

### `NODE_UPDATE` for a missing node creates it

Operations are not enforced as checks yet (an update could require the node to exist).

### The HITL list has no scope filter in the UI

The API and MCP have one.

## Vectors and scope

### Vectors written before a scope dimension was declared miss filters on it

They have no `scoped:<dimension>` flag, so scope filters on that dimension skip them. Run `npm run kg:reindex-vectors` after adding a dimension or restoring old data.

## Admin panel and backups

### Admin sessions are in memory, and plain HTTP is unencrypted

A server restart logs everyone out. Over plain HTTP the password and the session cookie travel unencrypted; use the admin panel from another machine only on a trusted network or behind HTTPS.

### Backups from before 2026-11-19 cannot be restored

They are version 1 (no schema). Download a new backup.

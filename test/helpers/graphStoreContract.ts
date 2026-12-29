// The rules every graph store follows, as one set of tests: test/graphStore.test.ts runs it on SQLite (npm test),
// test/graphStoreNeo4j.ts on the configured Neo4j (npm run test:neo4j). That database may hold real knowledge, so
// every record here has a "zztest_" name and a type of its own, is deleted after each test, and no test expects the
// rest of the graph to be empty.
import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import type { GraphNode, GraphPayload, GraphRelation } from "../../src/core/contracts/records.ts";
import { getScopeSettings, setScopeSettings } from "../../src/core/contracts/scope.ts";
import type { GraphStore } from "../../src/core/contracts/stores.ts";
import { searchWords } from "../../src/shared/searchWords.ts";
import { node as plainNode, relation as plainRelation } from "./testServices.ts";

const TYPE = "zztest_thing";
const OTHER_TYPE = "zztest_other";

const id = (name: string): string => `node:zztest_${name}`;
const node = (name: string, fields: Partial<GraphNode> = {}): GraphNode => ({ ...plainNode(`zztest_${name}`, TYPE), ...fields });
const relation = (source: string, type: string, target: string, fields: Partial<GraphRelation> = {}): GraphRelation => (
	{ ...plainRelation(`zztest_${source}`, `zztest_${type}`, `zztest_${target}`), ...fields }
);
const names = (nodes: GraphNode[]): string[] => nodes.map(({ name }) => name.replace("zztest_", ""));
const sorted = (values: string[]): string[] => [...values].sort();
const hasStatus = (status: number) => (error: unknown): boolean => (error as { status?: number }).status === status;

export function graphStoreContract(name: string, openStore: () => Promise<GraphStore>): void {
	describe(`graph store rules: ${name}`, () => {
		let store: GraphStore;
		const written = new Set<string>();
		const scopeSettings = getScopeSettings();

		async function apply(payload: Partial<GraphPayload>) {
			(payload.nodes ?? []).forEach((item) => written.add(item.id));
			return store.applyGraph({ nodes: [], relations: [], nodeDeletes: [], relationDeletes: [], ...payload } as GraphPayload);
		}
		const find = async (text: string, options = {}, limit = 50): Promise<string[]> => names(await store.textSearchNodes(searchWords(text), limit, options));

		before(async () => {
			setScopeSettings({ nodes: true, relations: true });
			store = await openStore();
		});
		afterEach(async () => {
			for (const nodeId of written) {
				await store.deleteNode(nodeId);
			}
			written.clear();
		});
		after(async () => {
			setScopeSettings(scopeSettings);
			await store.close();
		});

		describe("applying a payload", () => {
			it("stores nodes and relations and returns them as stored", async () => {
				const a = node("a", { label: "A Label", description: "First.\nSecond line, with \"quotes\" and ünïcode.", scope: ["bu:roofing", "module:permits"] });
				const link = relation("a", "uses", "b", { information: "nightly", description: "Why.", scope: ["bu:roofing"] });
				const stored = await apply({ nodes: [a, node("b")], relations: [link] });

				const { createdAt, updatedAt, ...fields } = stored.nodes[0]!;
				assert.deepEqual(fields, a);
				assert.ok(createdAt && createdAt === updatedAt);
				const { createdAt: linkCreated, updatedAt: linkUpdated, ...linkFields } = stored.relations[0]!;
				assert.deepEqual(linkFields, link);
				assert.ok(linkCreated && linkCreated === linkUpdated);

				assert.deepEqual(await store.getNode(a.id), stored.nodes[0]);
				assert.deepEqual(await store.getRelation(link.id), stored.relations[0]);
				assert.deepEqual(await store.getRelationsByIds([link.id, link.id, "rel:zztest_missing"]), stored.relations);
				assert.deepEqual(sorted(names(await store.getNodesByIds([id("a"), id("b"), id("b"), id("missing"), ""]))), ["a", "b"]);
				assert.deepEqual(sorted(await store.getExistingNodeIds([id("a"), id("missing")])), [id("a")]);
				assert.equal(await store.getNode(id("missing")), null);
				assert.equal(await store.getRelation("rel:zztest_missing"), null);
				assert.deepEqual(await store.getNodesByIds([]), []);
			});

			it("keeps what an update leaves blank, and replaces only the scope dimensions it states", async () => {
				const link = relation("a", "uses", "b", { information: "nightly", description: "Why.", scope: ["bu:roofing"] });
				const first = await apply({ nodes: [node("a", { description: "Kept.", scope: ["bu:roofing", "module:permits"] }), node("b")], relations: [link] });
				const second = await apply({
					nodes: [node("a", { label: "New Label", description: "  ", scope: ["bu:electrical", "bu:roofing"] })],
					relations: [{ ...link, information: "", description: "New reason.", scope: [] }],
				});

				const a = await store.getNode(id("a"));
				assert.equal(a!.label, "New Label");
				assert.equal(a!.description, "Kept.");
				assert.deepEqual(sorted(a!.scope), ["bu:electrical", "bu:roofing", "module:permits"]);
				assert.equal(a!.createdAt, first.nodes[0]!.createdAt);
				assert.ok(a!.updatedAt! >= first.nodes[0]!.updatedAt!);
				assert.deepEqual(second.nodes, [a]);
				const stored = await store.getRelation(link.id);
				assert.deepEqual([stored!.information, stored!.description, stored!.scope], ["nightly", "New reason.", ["bu:roofing"]]);
				assert.deepEqual(second.relations, [stored]);
			});

			it("stores nothing when one relation has no endpoint", async () => {
				await apply({ nodes: [node("kept", { description: "quillfeather" })] });
				await assert.rejects(apply({
					nodes: [node("new", { description: "quillfeather" }), node("kept", { description: "changed" })],
					relations: [relation("new", "uses", "missing")],
					nodeDeletes: [],
				}), hasStatus(409));
				assert.equal(await store.getNode(id("new")), null);
				assert.equal((await store.getNode(id("kept")))!.description, "quillfeather");
				assert.deepEqual(await find("quillfeather"), ["kept"], "the search by words did not change either");
			});

			it("deletes nodes with their relations, and deleting again changes nothing", async () => {
				const [ab, bc, ca] = [relation("a", "uses", "b"), relation("b", "uses", "c"), relation("c", "uses", "a")];
				await apply({ nodes: [node("a"), node("b"), node("c")], relations: [ab, bc, ca] });
				const deletes = { nodeDeletes: [{ id: id("b") }], relationDeletes: [{ id: ca.id }] } as Partial<GraphPayload>;
				const stored = await apply(deletes);
				assert.deepEqual(stored.deletedNodeIds, [id("b")]);
				assert.deepEqual(sorted(stored.deletedRelationIds), sorted([ab.id, bc.id, ca.id]));
				assert.equal(await store.getNode(id("b")), null);
				assert.deepEqual(await store.getRelationsByIds([ab.id, bc.id, ca.id]), []);
				assert.deepEqual((await apply(deletes)).deletedNodeIds, [id("b")]);
				assert.deepEqual(sorted(await store.getExistingNodeIds([id("a"), id("b"), id("c")])), [id("a"), id("c")]);
			});
		});

		describe("direct edits", () => {
			it("write a node exactly as given", async () => {
				const first = await apply({ nodes: [node("a", { description: "Old.", scope: ["bu:roofing"] })] });
				const stored = await store.upsertNode(node("a", { label: " Edited ", description: "", scope: ["module:permits"] }));
				assert.deepEqual([stored.label, stored.description, stored.scope, stored.createdAt], ["Edited", "", ["module:permits"], first.nodes[0]!.createdAt]);
				assert.deepEqual(await store.getNode(id("a")), stored);
			});

			it("replace a relation whose id changed, keeping the earliest creation time", async () => {
				const old = relation("a", "uses", "b", { information: "old" });
				const first = await apply({ nodes: [node("a"), node("b"), node("c")], relations: [old] });
				const changed = relation("a", "uses", "c", { information: "", scope: ["bu:roofing"] });
				const stored = await store.upsertRelation(changed, { replaceId: old.id });
				assert.deepEqual([stored.targetId, stored.information, stored.scope, stored.createdAt], [id("c"), "", ["bu:roofing"], first.relations[0]!.createdAt]);
				assert.equal(await store.getRelation(old.id), null);
				assert.deepEqual(await store.getRelationsForNode(id("a")), [stored]);

				await assert.rejects(store.upsertRelation(relation("a", "uses", "missing"), { replaceId: changed.id }), hasStatus(404));
				assert.deepEqual(await store.getRelation(changed.id), stored, "a refused edit keeps the old relation");
			});

			it("delete a node with its relations, and refuse a relation that is not there", async () => {
				const [ab, ca] = [relation("a", "uses", "b"), relation("c", "uses", "a")];
				await apply({ nodes: [node("a"), node("b"), node("c")], relations: [ab, ca] });
				assert.deepEqual(await store.deleteRelation(ab.id), { relationId: ab.id });
				await assert.rejects(store.deleteRelation(ab.id), hasStatus(404));
				assert.deepEqual(await store.deleteNode(id("a")), { nodeId: id("a"), relationIds: [ca.id] });
				assert.deepEqual(await store.deleteNode(id("a")), { nodeId: id("a"), relationIds: [] });
			});
		});

		describe("walks and paths", () => {
			// a -> b -> c -> d, a -> d (rare), e -> a, and a loop on b.
			const chain = (): Partial<GraphPayload> => ({
				nodes: [node("a"), node("b", { type: OTHER_TYPE }), node("c", { scope: ["bu:roofing"] }), node("d", { scope: ["bu:electrical"] }), node("e")],
				relations: [relation("a", "uses", "b"), relation("b", "uses", "c"), relation("c", "uses", "d"), relation("a", "rare", "d"), relation("e", "uses", "a"), relation("b", "uses", "b")],
			});
			const reached = async (from: string, depth: number, options = {}) => {
				const graph = await store.expandFromNodes([id(from)], depth, options);
				return {
					nodes: Object.fromEntries(graph.nodes.map((item) => [item.name.replace("zztest_", ""), item.distance]).sort()),
					relations: graph.relations.length,
					truncated: graph.truncated,
				};
			};

			it("reach every node within the depth, with its distance", async () => {
				await apply(chain());
				assert.deepEqual(await reached("a", 0), { nodes: { a: 0 }, relations: 0, truncated: false });
				assert.deepEqual(await reached("a", 1), { nodes: { a: 0, b: 1, d: 1, e: 1 }, relations: 3, truncated: false });
				assert.deepEqual(await reached("a", 2), { nodes: { a: 0, b: 1, c: 2, d: 1, e: 1 }, relations: 6, truncated: false });
				assert.deepEqual(await reached("missing", 2), { nodes: {}, relations: 0, truncated: false });
				const nearby = await store.getNodeNeighborhood(id("e"));
				assert.deepEqual(sorted(names(nearby.nodes)), ["a", "e"]);
			});

			it("start from several nodes, each distance counted from the nearest", async () => {
				await apply(chain());
				const graph = await store.expandFromNodes([id("e"), id("c"), id("c"), id("missing")], 1);
				assert.deepEqual(Object.fromEntries(graph.nodes.map((item) => [item.name.replace("zztest_", ""), item.distance]).sort()), { a: 1, b: 1, c: 0, d: 1, e: 0 });
				assert.deepEqual(sorted(graph.relations.map((item) => item.id)), sorted([relation("b", "uses", "c"), relation("c", "uses", "d"), relation("e", "uses", "a")].map((item) => item.id)));
			});

			it("follow only the direction, types and scope asked for, up to the limit", async () => {
				await apply(chain());
				assert.deepEqual((await reached("a", 4, { direction: "out" })).nodes, { a: 0, b: 1, c: 2, d: 1 });
				assert.deepEqual((await reached("a", 4, { direction: "in" })).nodes, { a: 0, e: 1 });
				assert.deepEqual((await reached("a", 4, { direction: "out", relationTypes: ["zztest_uses"] })).nodes, { a: 0, b: 1, c: 2, d: 3 });
				assert.deepEqual((await reached("a", 4, { nodeTypes: [TYPE] })).nodes, { a: 0, c: 2, d: 1, e: 1 });
				assert.deepEqual((await reached("a", 4, { scope: "bu:roofing" })).nodes, { a: 0, b: 1, c: 2, e: 1 });
				const cut = await reached("a", 4, { limit: 2 });
				assert.equal(Object.keys(cut.nodes).length, 2);
				assert.equal(cut.truncated, true);
			});

			it("find the shortest paths, in either direction", async () => {
				await apply(chain());
				const paths = async (from: string, to: string, options = {}) => (await store.findPaths!(id(from), id(to), options)).map((path) => names(path.nodes).join(" "));
				assert.deepEqual(await paths("d", "a"), ["d a"]);
				assert.deepEqual(await paths("d", "a", { relationTypes: ["zztest_uses"] }), ["d c b a"]);
				assert.deepEqual(await paths("d", "a", { relationTypes: ["zztest_uses"], maxDepth: 2 }), []);
				assert.deepEqual(sorted(await paths("a", "c")), ["a b c", "a d c"]);
				assert.equal((await paths("a", "c", { limit: 1 })).length, 1);
				assert.deepEqual(await paths("a", "missing"), []);
				const [path] = await store.findPaths!(id("d"), id("a"), { relationTypes: ["zztest_uses"] });
				assert.deepEqual(path!.relations.map(({ id: relationId }) => relationId), [relation("c", "uses", "d"), relation("b", "uses", "c"), relation("a", "uses", "b")].map((item) => item.id));
			});
		});

		describe("search box (text as typed)", () => {
			it("finds parts of words in every field, exact names first, whatever the case", async () => {
				await apply({
					nodes: [
						node("one", { label: "Zzquill Ärmel", description: "x" }),
						node("two", { label: "Zzquill", description: "x" }),
						node("three", { label: "Other", description: "Mentions a zzquillfeather.", type: OTHER_TYPE, scope: ["bu:roofing"] }),
					],
				});
				const typed = async (text: string, options = {}, limit = 20) => names(await store.searchNodes(text, limit, options));
				assert.deepEqual(await typed("ZZQUILL"), ["two", "one", "three"]);
				assert.deepEqual(await typed("quillf"), ["three"]);
				assert.deepEqual(await typed("zzquill ärm"), ["one"]);
				assert.deepEqual(await typed("zzquill", { type: OTHER_TYPE }), ["three"]);
				assert.deepEqual(await typed("zzquill", { scope: "bu:electrical" }), ["two", "one"]);
				assert.deepEqual(await typed("zzquill", {}, 1), ["two"]);
				assert.deepEqual(await typed("zztest_t"), ["three", "two", "one"], "by name before by type (zztest_thing)");
				assert.deepEqual(await typed("  "), []);
				assert.deepEqual(await typed("zzquill%"), [], "no wildcards");
			});
		});

		describe("search by words (BM25)", () => {
			it("finds half of a name, and puts a match in the name first", async () => {
				await apply({
					nodes: [
						node("mention", { description: "Calls ZzquillFeather before a visit." }),
						node("named", { label: "ZzquillFeather", description: "Checks a visit before it starts." }),
						node("unrelated", { description: "Something else." }),
					],
				});
				assert.deepEqual(await find("zzquill", { nameWeight: 1.5 }), ["named", "mention"]);
				assert.deepEqual(await find("the zzquill feather"), await find("ZzquillFeather"));
				assert.deepEqual(await find("zzqui"), [], "whole words only");
				assert.deepEqual(await find(""), []);
			});

			it("counts a match in the name as many times as asked", async () => {
				await apply({
					nodes: [
						node("mention", { description: "zzquill zzquill zzquill" }),
						node("named", { label: "Zzquill", description: "A long description that says nothing about it, with many other words around, so it scores low by itself." }),
					],
				});
				assert.deepEqual(await find("zzquill", { nameWeight: 20 }), ["named", "mention"]);
			});

			it("puts records with more of the words first", async () => {
				await apply({ nodes: [node("p1", { description: "zzamber" }), node("p2", { description: "zzamber zzbirch" }), node("p3", { description: "zzbirch zzcedar zzamber" })] });
				assert.deepEqual((await find("zzamber zzbirch zzcedar"))[0], "p3");
				assert.equal((await find("zzamber zzbirch zzcedar")).length, 3);
				assert.equal((await find("zzamber zzbirch zzcedar", {}, 2)).length, 2);
			});

			it("applies the type and scope before the limit", async () => {
				await apply({
					nodes: [
						...Array.from({ length: 6 }, (_, index) => node(`many${index}`, { label: "Zzquill", scope: ["bu:electrical"] })),
						node("wanted", { description: "A longer text that mentions zzquill once.", type: OTHER_TYPE, scope: ["bu:roofing"] }),
						node("open", { description: "Another longer text that mentions zzquill once, without a scope." }),
					],
				});
				assert.deepEqual(await find("zzquill", { type: OTHER_TYPE }, 2), ["wanted"]);
				assert.deepEqual(sorted(await find("zzquill", { scope: "bu:roofing" }, 2)), ["open", "wanted"]);
			});

			it("finds relations by their type, their endpoints' names and their text", async () => {
				const link = relation("zzquill_screen", "feeds", "b", { information: "zzcarrier", description: "Every zznight.", scope: ["bu:roofing"] });
				await apply({ nodes: [node("zzquill_screen"), node("b")], relations: [link, relation("b", "uses", "b")] });
				const search = async (text: string, options = {}) => (await store.textSearchRelations(searchWords(text), 20, options)).map((item) => item.id);
				for (const text of ["zzquill", "zzcarrier", "zznight"]) {
					assert.deepEqual(await search(text), [link.id], text);
				}
				assert.deepEqual(await search("zzquill", { relation: "zztest_uses" }), []);
				assert.deepEqual(await search("zzquill", { relation: "zztest_feeds", scope: "bu:roofing" }), [link.id]);
				assert.deepEqual(await search("zzquill", { scope: "bu:electrical" }), []);
				assert.deepEqual((await store.textSearchRelations(["zzquill"], 5))[0], await store.getRelation(link.id));
			});

			it("follows every change of a record", async () => {
				const link = relation("a", "uses", "b", { information: "zzfirst" });
				const relationIds = async (text: string) => (await store.textSearchRelations([text], 20)).map((item) => item.id);
				await apply({ nodes: [node("a", { description: "zzfirst" }), node("b")], relations: [link] });
				await apply({ nodes: [node("a", { description: "zzsecond" })] });
				assert.deepEqual([await find("zzfirst"), await find("zzsecond")], [[], ["a"]]);
				await apply({ nodes: [node("a", { label: "Zzlabel", description: "" })] });
				assert.deepEqual([await find("zzsecond"), await find("zzlabel")], [["a"], ["a"]], "a kept description stays findable");
				await store.upsertNode(node("a", { description: "zzthird" }));
				assert.deepEqual([await find("zzsecond"), await find("zzlabel"), await find("zzthird")], [[], [], ["a"]]);

				const changed = relation("a", "feeds", "b", { information: "zzfourth" });
				await store.upsertRelation(changed, { replaceId: link.id });
				assert.deepEqual([await relationIds("zzfirst"), await relationIds("zzfourth")], [[], [changed.id]]);
				await store.deleteNode(id("a"));
				assert.deepEqual([await find("zzthird"), await relationIds("zzfourth")], [[], []]);
			});

			it("takes the words of a long text, and reads none of them as query syntax", async () => {
				await apply({ nodes: [node("a", { description: "zzlast" }), node("b", { description: "zzodd" })] });
				const words = Array.from({ length: 3000 }, (_, index) => `zzfiller${index}`);
				assert.deepEqual(names(await store.textSearchNodes([...words, "zzlast"], 5)), ["a"]);
				assert.deepEqual(names(await store.textSearchNodes(["AND", "NOT", "NEAR(", "\"", "*", "a:b", "\\", "zzodd"], 5000)).filter((name) => ["a", "b"].includes(name)), ["b"]);
			});
		});

		describe("overviews", () => {
			it("list the types with their counts, and every id", async () => {
				const link = relation("a", "uses", "b");
				await apply({ nodes: [node("a"), node("b"), node("c", { type: OTHER_TYPE })], relations: [link] });
				const { nodeTypes, relationTypes } = await store.countByType();
				assert.deepEqual(nodeTypes.filter(({ type }) => type.startsWith("zztest_")), [{ type: TYPE, count: 2 }, { type: OTHER_TYPE, count: 1 }]);
				assert.deepEqual(relationTypes.filter(({ type }) => type.startsWith("zztest_")), [{ type: "zztest_uses", count: 1 }]);
				const { nodeIds, relationIds } = await store.listIds();
				assert.ok([id("a"), id("b"), id("c")].every((nodeId) => nodeIds.includes(nodeId)) && relationIds.includes(link.id));
				assert.ok(await store.getRandomNode());
			});

			it("show the most recently changed nodes, and only the relations between them", async () => {
				await apply({ nodes: [node("old"), node("b"), node("a")], relations: [relation("old", "uses", "a"), relation("a", "uses", "b")] });
				await new Promise((resolve) => setTimeout(resolve, 5));
				await apply({ nodes: [node("b"), node("a")] });
				for (const graph of [await store.getGraphPreview(2), await store.getGraphSnapshot(2)]) {
					assert.deepEqual(names(graph.nodes), ["a", "b"]);
					assert.deepEqual(graph.relations.map((item) => item.id), [relation("a", "uses", "b").id]);
				}
			});
		});
	});
}

// test/tiles/buildExtraColumns.test.js
//==========================================================
// buildTiles extraColumns: a LAZ whose points carry a "fragment" u32 in
// extra bytes (a KAP cloud's Fragments labels) builds with an added
// column of the same values in every node (raw and compressed, on the
// pool or this thread), which setColumn then edits; bad options are
// refused before anything is written.
//==========================================================
/* prettier-ignore-file */
import { test } from "node:test";
import assert from "node:assert/strict";
import { openLas, writeLas, buildTiles } from "../../src/index.js";

var N = 30000;
function cloud() {
	var x = new Float64Array(N), y = new Float64Array(N), z = new Float64Array(N), fragment = new Float64Array(N);
	for (var i = 0; i < N; i++) { x[i] = 478000 + (i * 7919 % 1000) / 10; y[i] = 6771000 + (i * 104729 % 1000) / 10; z[i] = 240 + (i % 97) / 10; fragment[i] = i % 5 === 0 ? 0 : 1 + (i % 4000); }
	return { count: N, x: x, y: y, z: z, fragment: fragment };
}
var EXTRA = { extraBytes: [{ name: "fragment", type: "u32" }], scale: { x: 0.001, y: 0.001, z: 0.001 } };

async function every(store, fields) {
	var out = {};
	for (var key of Object.keys(store.manifest.nodes)) { var t = await store.readTile(key, { fields: fields }); out[key] = fields.map(function (f) { return Array.from(t[f]); }); }
	return out;
}

test("the extra-bytes labels become an added column in every node, raw or compressed, pool or not", async function () {
	for (var laz of [false, true]) for (var compress of [false, true]) for (var threads of [1, 2]) {
		var bytes = await writeLas(cloud(), Object.assign({ compress: laz }, EXTRA));
		var store = await buildTiles(await openLas(bytes), { where: { memory: new Map() }, tilePoints: 2000, chunkPoints: 8000, compress: compress, threads: threads, extraColumns: [{ extra: "fragment", name: "fragment_2" }] });
		var what = (laz ? "LAZ" : "LAS") + (compress ? " compressed" : "") + " threads " + threads;
		assert.deepEqual(store.manifest.columns, [{ name: "fragment_2", type: "u32", fill: 0 }], what);
		assert.ok(Object.keys(store.manifest.nodes).length > 8, what);
		var got = await every(store, ["fragment", "fragment_2"]), total = 0;
		Object.keys(got).forEach(function (k) { assert.deepEqual(got[k][1], got[k][0], what + " node " + k); total += got[k][0].length; });
		assert.equal(total, N, what);
		// the added column is editable: one node's first point becomes rock 9999
		var key = Object.keys(store.manifest.nodes).find(function (k) { return store.manifest.nodes[k].count; });
		await store.setColumn({ deletes: store.manifest.deletes, count: 1, tiles: { [key]: Uint32Array.of(0) } }, "fragment_2", 9999);
		var after = await store.readTile(key, { fields: ["fragment", "fragment_2"] });
		assert.equal(after.fragment_2[0], 9999, what);
		assert.equal(after.fragment[0], got[key][0][0], what + ": the extra bytes stay as they were");
		store.close();
	}
});

test("extraColumns: another type, and bad options refused", async function () {
	var las = await openLas(await writeLas(cloud(), EXTRA));
	var s = await buildTiles(las, { where: { memory: new Map() }, tilePoints: 5000, threads: 1, extraColumns: [{ extra: "fragment", name: "f64copy", type: "f64" }] });
	assert.equal(s.manifest.columns[0].type, "f64");
	var k = Object.keys(s.manifest.nodes).find(function (q) { return s.manifest.nodes[q].count; }), t = await s.readTile(k, { fields: ["fragment", "f64copy"] });
	assert.ok(t.f64copy instanceof Float64Array);
	assert.deepEqual(Array.from(t.f64copy), Array.from(t.fragment));
	for (var bad of ["x", [null], [{ extra: "nope", name: "a" }], [{ extra: "fragment", name: "x" }], [{ extra: "fragment", name: "fragment" }],
		[{ extra: "fragment", name: "" }], [{ extra: "fragment", name: "a", type: "u7" }], [{ extra: "fragment", name: "a" }, { extra: "fragment", name: "a" }]])
		await assert.rejects(buildTiles(las, { where: { memory: new Map() }, extraColumns: bad }), { code: "INVALID_ARGUMENT" }, JSON.stringify(bad));
	var none = await buildTiles(las, { where: { memory: new Map() }, threads: 1, extraColumns: [] });
	assert.deepEqual(none.manifest.columns, []);
});

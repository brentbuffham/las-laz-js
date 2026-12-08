// test/tiles/readAddedOnly.test.js
//==========================================================
// A read asking only for added columns decodes no record: readTile and
// readTiles give the column and the count, the same values a read with
// the record fields gives, and no decode pool is started for it.
//==========================================================
/* prettier-ignore-file */
import { test } from "node:test";
import assert from "node:assert/strict";
import { openLas } from "../../src/LasReader.js";
import { buildTiles } from "../../src/tiles/build.js";
import { tileLas } from "../helpers/tileFiles.js";

var BYTES = tileLas({ pointFormat: 3, n: 12000, seed: 82 });

test("only added columns: the values and counts of a full read, nothing decoded", async function () {
	for (var compress of [false, true]) {
		var store = await buildTiles(await openLas(BYTES), { where: { memory: new Map() }, tilePoints: 600, compress: compress });
		await store.addColumn("fragment", "u32", 0);
		var keys = Object.keys(store.manifest.nodes).filter(function (k) { return store.manifest.nodes[k].count; });
		assert.ok(keys.length >= 4, keys.length + " tiles");
		var sel = { deletes: store.manifest.deletes, count: 0, tiles: {} }, vals = {};
		keys.forEach(function (k, i) { var n = store.manifest.nodes[k].count; sel.tiles[k] = Uint32Array.from({ length: n }, function (_, j) { return j; }); vals[k] = Uint32Array.from({ length: n }, function (_, j) { return i * 100000 + j; }); sel.count += n; });
		await store.setColumn(sel, "fragment", vals);
		var seen = 0;
		for await (var t of store.readTiles(keys, { fields: ["fragment"] })) {
			var full = await store.readTile(t.key, { fields: ["x", "fragment"] });
			assert.equal(t.points.count, store.manifest.nodes[t.key].count);
			assert.deepEqual(Array.from(t.points.fragment), Array.from(full.fragment));
			assert.equal(t.points.x, undefined);
			seen++;
		}
		assert.equal(seen, keys.length);
		var one = await store.readTile(keys[1], { fields: ["fragment"] });
		assert.equal(one.count, store.manifest.nodes[keys[1]].count);
		assert.deepEqual(Array.from(one.fragment), Array.from(vals[keys[1]]));
		assert.equal(store._pool, undefined, "no decode pool for a column-only read");
		store.close();
	}
});

// test/tiles/storePolygon.test.js
//==========================================================
// findFragmentsParallel / findFacetsParallel on a tile store with a
// polygon: the run covers the points inside it (as selectPolygon), tile
// by tile, as a run in memory on those points does; points outside take
// the outside label, in byTile and in the written column; a polygon
// over nothing; bad options; a tile that fails names the step and the
// tile, and a worker's own error its top stack frames.
//==========================================================
/* prettier-ignore-file */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openLas, writeLas, buildTiles, findFragmentsParallel, findFacetsParallel } from "../../src/index.js";
import { rockPile } from "../helpers/rocks.js";
import { REGION_JOBS } from "../../src/tiles/regionJobs.js";

var E = 478000, N = 6771000, H = 240, OUT = 0xfffffffe;

function utm(cols) {
	var n = cols.count, out = { count: n, x: new Float64Array(n), y: new Float64Array(n), z: new Float64Array(n) };
	for (var i = 0; i < n; i++) { out.x[i] = cols.x[i] + E; out.y[i] = cols.y[i] + N; out.z[i] = cols.z[i] + H; }
	return out;
}
var dirs = [];
async function storeOf(cols) {
	var bytes = await writeLas(utm(cols), { scale: { x: 0.001, y: 0.001, z: 0.001 } });
	var where = { dir: fs.mkdtempSync(path.join(os.tmpdir(), "lazpoly-")) };
	dirs.push(where.dir);
	return buildTiles(await openLas(bytes), { where: where, tilePoints: 20000, replace: true });
}
test.after(function () { dirs.forEach(function (d) { fs.rmSync(d, { recursive: true, force: true }); }); });

var PILE = rockPile({ count: 30, swebrec: { x50: 0.5, xmax: 1.2, b: 2 }, extent: 8, spacing: 0.02, noise: 0.002, seed: 4, fines: "pebbles" });
// an L over the pile (world), leaving its top right corner out
var L_POLY = [E + 0.5, N + 0.5, E + 7.5, N + 0.5, E + 7.5, N + 4, E + 4, N + 4, E + 4, N + 7.5, E + 0.5, N + 7.5];
var OPTS = { method: "hybrid", tile: 2.5, overlap: 1.5, threads: 2 };

// the store's points inside a polygon, as columns about (E, N, H), and their (key, index)
async function inside(store, poly) {
	var sel = await store.selectPolygon(poly), keys = Object.keys(sel.tiles).filter(function (k) { return sel.tiles[k].length; }).sort();
	var x = [], y = [], z = [], at = [];
	for await (var t of store.readTiles(keys, { fields: ["x", "y", "z"] })) {
		var idx = sel.tiles[t.key];
		for (var j = 0; j < idx.length; j++) { x.push(t.points.x[idx[j]] - E); y.push(t.points.y[idx[j]] - N); z.push(t.points.z[idx[j]] - H); at.push(t.key + "/" + idx[j]); }
	}
	return { count: x.length, x: Float64Array.from(x), y: Float64Array.from(y), z: Float64Array.from(z), at: at, sel: sel };
}

test("fragments in a polygon: the points inside run tile by tile, as in memory; outside points take the outside label", async function () {
	var store = await storeOf(PILE.cols);
	var ins = await inside(store, L_POLY);
	var mem = await findFragmentsParallel(ins, OPTS);
	var st = await findFragmentsParallel(store, Object.assign({ polygon: L_POLY, outside: OUT, localOrigin: { x: E, y: N, z: H } }, OPTS));
	assert.equal(st.points, ins.count, "the points run on are the polygon's");
	assert.ok(st.tiles >= 4, st.tiles + " tiles");
	assert.ok(Math.abs(st.fragments.length - mem.fragments.length) <= 0.1 * mem.fragments.length + 2, st.fragments.length + " vs " + mem.fragments.length);
	assert.ok(st.fromWatershed > 0 && st.fromFacets >= 0);
	// every rock's centroid is inside the polygon's box; no rock in the corner left out
	st.fragments.forEach(function (f) { assert.ok(!(f.centroid[0] > 4.3 && f.centroid[1] > 4.3), "a rock in the corner left out: " + f.centroid); });
	// labels: inside points 0 or a rock, the rest of the listed nodes outside; nodes not listed are all outside
	var insideSet = new Set(ins.at), rocks = 0, outs = 0;
	Object.keys(st.byTile).forEach(function (k) {
		var lab = st.byTile[k];
		assert.equal(lab.length, store.manifest.nodes[k].count);
		for (var j = 0; j < lab.length; j++) {
			var isIn = insideSet.has(k + "/" + j);
			if (isIn) { assert.notEqual(lab[j], OUT, "an inside point labelled outside"); if (lab[j]) rocks++; }
			else { assert.equal(lab[j], OUT, "an outside point not labelled outside"); outs++; }
		}
	});
	assert.ok(rocks > 0.3 * ins.count, rocks + " of " + ins.count + " in rocks");
	assert.ok(outs > 0);
});

test("the polygon run as a column: outside points read the outside label, in every node", async function () {
	var store = await storeOf(PILE.cols);
	var st = await findFragmentsParallel(store, Object.assign({ polygon: L_POLY, outside: OUT, column: "rock" }, OPTS));
	var ins = await inside(store, L_POLY), insideSet = new Set(ins.at), checked = 0;
	for await (var t of store.readTiles(Object.keys(store.manifest.nodes).filter(function (k) { return store.manifest.nodes[k].count; }), { fields: ["rock"] })) {
		var col = t.points.rock, want = st.byTile[t.key];
		for (var j = 0; j < col.length; j++, checked++) {
			if (insideSet.has(t.key + "/" + j)) assert.equal(col[j], want[j]);
			else assert.equal(col[j], OUT);
		}
	}
	assert.equal(checked, store.count);
	// set again with a polygon over another part: the first run's labels are gone outside it
	var right = [E + 4.5, N + 0.5, E + 7.5, N + 0.5, E + 7.5, N + 3.5, E + 4.5, N + 3.5];
	await findFragmentsParallel(store, Object.assign({ polygon: right, outside: OUT, column: "rock" }, OPTS));
	var ins2 = new Set((await inside(store, right)).at), n2 = 0;
	for await (var t2 of store.readTiles(Object.keys(store.manifest.nodes).filter(function (k) { return store.manifest.nodes[k].count; }), { fields: ["rock"] })) {
		for (var q = 0; q < t2.points.count; q++) if (!ins2.has(t2.key + "/" + q)) { assert.equal(t2.points.rock[q], OUT); n2++; }
	}
	assert.ok(n2 > 0);
});

test("facets in a polygon: as in memory on its points; outside 0 by default", async function () {
	var store = await storeOf(PILE.cols);
	var ins = await inside(store, L_POLY);
	var fo = { maxDistance: 0.06, maxAngle: 10, tile: 2.5, threads: 2 };
	var mem = await findFacetsParallel(ins, fo);
	var st = await findFacetsParallel(store, Object.assign({ polygon: L_POLY }, fo));
	assert.equal(st.points, ins.count);
	assert.ok(Math.abs(st.facets.length - mem.facets.length) <= 0.15 * mem.facets.length + 3, st.facets.length + " vs " + mem.facets.length);
	var insideSet = new Set(ins.at);
	Object.keys(st.byTile).forEach(function (k) { var lab = st.byTile[k]; for (var j = 0; j < lab.length; j++) if (!insideSet.has(k + "/" + j)) assert.equal(lab[j], 0); });
});

test("a polygon over no point: nothing run, an existing column all outside", async function () {
	var store = await storeOf(PILE.cols);
	var far = [E + 100, N + 100, E + 110, N + 100, E + 110, N + 110];
	var r = await findFragmentsParallel(store, Object.assign({ polygon: far, outside: 7, column: "rock" }, OPTS));
	assert.equal(r.points, 0);
	assert.equal(r.fragments.length, 0);
	assert.ok(store.manifest.columns.some(function (c) { return c.name === "rock"; }));
	for await (var t of store.readTiles(Object.keys(store.manifest.nodes).filter(function (k) { return store.manifest.nodes[k].count; }), { fields: ["rock"] })) {
		for (var j = 0; j < t.points.count; j++) assert.equal(t.points.rock[j], 7);
	}
});

test("polygon and outside refused when wrong", async function () {
	var store = await storeOf(PILE.cols);
	await assert.rejects(findFragmentsParallel(store, Object.assign({ outside: 3 }, OPTS)), /outside needs polygon/);
	await assert.rejects(findFragmentsParallel(store, Object.assign({ polygon: L_POLY, outside: -1 }, OPTS)), /outside must be a whole number/);
	await assert.rejects(findFragmentsParallel(store, Object.assign({ polygon: [1, 2, 3] }, OPTS)), /polygon/);
	await assert.rejects(findFacetsParallel(store, { maxDistance: 0.06, polygon: [1, 2, 3, 4] }), /polygon/);
});

test("a work tile that fails names the step, the tile and its points; a worker's own error its top stack frames", async function () {
	var store = await storeOf(PILE.cols);
	// here (threads 1): the job throws as a worker out of memory would
	var real = REGION_JOBS.fragmentsRegion;
	REGION_JOBS.fragmentsRegion = async function () { function facetOutline() { new Uint8Array(4); throw new RangeError("Array buffer allocation failed"); } facetOutline(); };
	try {
		await assert.rejects(findFragmentsParallel(store, Object.assign({}, OPTS, { threads: 1 })), function (e) {
			return /^fragments on work tile 1 of \d+ \(about [\d,]+ points read with its overlap\): Array buffer allocation failed \(at facetOutline \(storePolygon\.test\.js\)/.test(e.message);
		});
	} finally { REGION_JOBS.fragmentsRegion = real; }
	// in a worker: a bad option reaches the worker's job as an error the library did not raise
	await assert.rejects(findFragmentsParallel(store, Object.assign({}, OPTS, { polygon: L_POLY, facetOptions: { maxAngle: 45 }, fill: true, k: 16, viewpoint: { bad: 1 } })), function (e) {
		return /work tile \d+ of \d+/.test(e.message);
	});
});

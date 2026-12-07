// test/tiles/packs.test.js
//==========================================================
// Store layout 2: buildTiles writes each chunk's nodes into one pack
// file (pack/<chunk key>.pack), not a file per node. A packed build
// reads the same points as one file per node; old (layout 1) stores
// open, edit and stay layout 1; an edit after a packed build writes
// single files, and undo / redo (snapshots) go across it; a pack goes
// once no node or snapshot uses it; a clone copies packs whole; an
// abort in the tiles step leaves nothing behind.
//==========================================================
/* prettier-ignore-file */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openLas } from "../../src/LasReader.js";
import { buildTiles } from "../../src/tiles/build.js";
import { openTiles, listTiles, tileName } from "../../src/tiles/TileStore.js";
import { cloneStore } from "../../src/tiles/clone.js";
import { openBackend } from "../../src/tiles/backends.js";
import { readManifest, writeManifest, LAYOUT_VERSION } from "../../src/tiles/manifest.js";
import { decodeTile } from "../../src/tiles/tileFile.js";
import { tileLas, sourceRecords, storeRecords } from "../helpers/tileFiles.js";
import { createFakeRoot } from "../helpers/fakeOpfs.js";

var BYTES = tileLas({ pointFormat: 7, n: 30000, seed: 301, flatZ: undefined });
var BOX = { minX: 478040, maxX: 478120, minY: 6772030, maxY: 6772150 };
var OPTS = { tilePoints: 250, chunkPoints: 10000 };   // several chunks, each several nodes deep

async function build(where, extra) { return buildTiles(await openLas(BYTES), Object.assign({ where: where }, OPTS, extra || {})); }

// The store as las-laz-js 0.23 and earlier wrote it: layout 1, every node in its own file, no pack
async function asLayout1(where) {
	var be = await openBackend(where), m = (await readManifest(be)).body;
	for (var k of Object.keys(m.nodes)) {
		var n = m.nodes[k];
		if (!n.pack) continue;
		await be.put(tileName(k, n.gen), await be.getRange(n.pack, n.at, n.size));
		m.nodes[k] = { count: n.count, gen: n.gen, box: n.box };
	}
	for (var name of await be.list()) if (/\.pack$/.test(name)) await be.remove(name);
	m.layout = 1;
	await writeManifest(be, m);
	return openTiles(where);
}

function files(names) { return names.filter(function (n) { return /\.(tile|pack)$/.test(n); }); }

test("a packed build: a pack per chunk, far fewer files than nodes, and the same points as one file per node", async function () {
	for (var compress of [false, true]) {
		var map = new Map(), store = await build({ memory: map }, { compress: compress });
		var m = store.manifest, keys = Object.keys(m.nodes), names = files(await store._backend.list());
		var packs = names.filter(function (n) { return /\.pack$/.test(n); });
		assert.equal(m.layout, LAYOUT_VERSION);
		assert.equal(LAYOUT_VERSION, 2);
		assert.ok(packs.length >= 3, "several chunks, a pack each (" + packs.length + ")");
		assert.ok(names.length < keys.length / 2, names.length + " files for " + keys.length + " nodes");
		// each packed node's range is its own tile, back to back in its pack
		var byPack = {};
		keys.forEach(function (k) { var n = m.nodes[k]; if (n.pack) (byPack[n.pack] = byPack[n.pack] || []).push(n); });
		Object.keys(byPack).forEach(function (p) {
			var ns = byPack[p].sort(function (a, b) { return a.at - b.at; }), at = 0;
			ns.forEach(function (n) { assert.equal(n.at, at); assert.equal(n.at % 8, 0); at += n.size; });
			assert.equal(map.get(p).length, at, "nothing in " + p + " but its nodes");
		});
		var sizes = 0;
		keys.forEach(function (k) { sizes += m.nodes[k].size || 0; });
		assert.ok(sizes > 0 && sizes < m.bytes);
		assert.deepEqual(await storeRecords(store), sourceRecords(BYTES), "compress " + compress + ": every point once");
		// the same store, one file per node: the same tiles, point for point
		var tiles = {};
		for (var k0 of keys) tiles[k0] = await store.readTile(k0);
		var single = await asLayout1({ memory: map });
		assert.deepEqual(files(await single._backend.list()).length, keys.length);
		for (var k of keys) assert.deepEqual(await single.readTile(k), tiles[k], k);
		await store.close(); await single.close();
	}
});

test("a packed build on OPFS and in a folder reads through ranges", async function () {
	var root = createFakeRoot("root");
	var a = await build({ opfs: "packs", root: root }, { compress: true });
	var dir = fs.mkdtempSync(path.join(os.tmpdir(), "lasjs-packs-"));
	try {
		var b = await build({ dir: dir });
		assert.ok(fs.readdirSync(path.join(dir, "pack")).length >= 3);
		var again = await openTiles({ opfs: "packs", root: root }), bAgain = await openTiles({ dir: dir });
		assert.deepEqual(await storeRecords(again), sourceRecords(BYTES));
		assert.deepEqual(await storeRecords(bAgain), sourceRecords(BYTES));
		assert.equal(await (await openBackend({ dir: dir })).getRange("pack/none.pack", 0, 8), null, "a missing file is null");
		var k = Object.keys(b.manifest.nodes).filter(function (key) { return b.manifest.nodes[key].pack; })[0], n = b.manifest.nodes[k];
		var short = await (await openBackend({ dir: dir })).getRange(n.pack, fs.statSync(path.join(dir, n.pack)).size - 4, 100);
		assert.equal(short.length, 4, "a range past the end comes back short");
		a.close(); b.close(); again.close(); bAgain.close();
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("a layout 1 store (a file per node) opens, edits, stays layout 1 and writes tile files an older las-laz-js reads", async function () {
	var map = new Map();
	await (await build({ memory: map })).close();
	var old = await asLayout1({ memory: map });
	assert.equal(old.manifest.layout, 1);
	var before = await storeRecords(old);
	var snap = await old.snapshot();
	var sel = await old.selectBox(BOX);
	assert.ok(sel.count > 0);
	await old.deletePoints(sel);
	await old.setColumn(await old.selectBox({}), "classification", 5);
	await old.addColumn("facet", "i32", -1);
	assert.equal(old.manifest.layout, 1, "an edit leaves the layout as it was");
	assert.equal(Object.keys(old.manifest.nodes).filter(function (k) { return old.manifest.nodes[k].pack; }).length, 0);
	for (var name of files(await old._backend.list())) assert.equal(new DataView(map.get(name).buffer, map.get(name).byteOffset).getUint16(4, true), 1, name + ": tile version 1");
	var again = await openTiles({ memory: map });
	assert.equal(again.count, old.count);
	await again.restoreSnapshot(snap.id);
	assert.deepEqual(await storeRecords(again), before);
	await old.close(); await again.close();
});

test("an edit after a packed build writes single files; undo and redo go across it; a pack goes with its last node", async function () {
	for (var compress of [false, true]) {
		var map = new Map(), store = await build({ memory: map }, { compress: compress });
		var before = await storeRecords(store), packs = files(Array.from(map.keys())).filter(function (n) { return /\.pack$/.test(n); });
		var undo = await store.snapshot("before");
		var sel = await store.selectBox(BOX);
		await store.deletePoints(sel);
		var after = await storeRecords(store), afterNodes = JSON.parse(JSON.stringify(store.manifest.nodes));
		var touched = Object.keys(sel.tiles).filter(function (k) { return store.manifest.nodes[k].gen > 0; });
		assert.ok(touched.length > 0);
		touched.forEach(function (k) { assert.equal(store.manifest.nodes[k].pack, undefined, k + " in its own file now"); assert.ok(map.has(tileName(k, store.manifest.nodes[k].gen))); });
		packs.forEach(function (p) { assert.ok(map.has(p), p + " kept for the snapshot"); });
		var redo = await store.snapshot("after");
		await store.restoreSnapshot(undo.id);   // undo
		assert.deepEqual(await storeRecords(store), before, "compress " + compress + ": undo");
		var again = await openTiles({ memory: map });   // a reload between undo and redo
		await again.restoreSnapshot(redo.id);   // redo
		assert.deepEqual(await storeRecords(again), after, "redo");
		assert.deepEqual(again.manifest.nodes, afterNodes);
		assert.deepEqual(again.snapshots(), [], "both snapshots used up");
		// every node rewritten: no node uses a pack, and the packs go with the edit
		await again.setColumn(await again.selectBox({}), "classification", 2);
		assert.equal(again.snapshots().length, 0);
		assert.equal(Object.keys(again.manifest.nodes).filter(function (k) { return again.manifest.nodes[k].pack; }).length, 0);
		assert.deepEqual(files(Array.from(map.keys())).filter(function (n) { return /\.pack$/.test(n); }), [], "no pack left");
		assert.deepEqual(files(Array.from(map.keys())).sort(), Object.keys(again.manifest.nodes).map(function (k) { return tileName(k, again.manifest.nodes[k].gen); }).sort());
		await store.close(); await again.close();
	}
});

test("a pack some nodes still use stays; an opening sweeps a pack no node uses", async function () {
	var map = new Map(), store = await build({ memory: map });
	var sel = await store.selectBox(BOX);
	await store.deletePoints(sel);
	var used = new Set(Object.keys(store.manifest.nodes).map(function (k) { return store.manifest.nodes[k].pack; }).filter(Boolean));
	assert.ok(used.size > 0);
	used.forEach(function (p) { assert.ok(map.has(p)); });
	map.set("pack/9-0-0-0.pack", new Uint8Array(64));   // left by a build or edit cut short
	await (await openTiles({ memory: map })).close();
	assert.equal(map.has("pack/9-0-0-0.pack"), false);
	used.forEach(function (p) { assert.ok(map.has(p)); });
	await store.close();
});

test("cloneStore copies packs whole; the copy reads and edits", async function () {
	var store = await build({ memory: new Map() }, { compress: true });
	var dir = fs.mkdtempSync(path.join(os.tmpdir(), "lasjs-packclone-")), progress = [];
	try {
		var copy = await cloneStore(store, { dir: dir }, { onProgress: function (p) { progress.push(p.done + "/" + p.total); } });
		assert.deepEqual(copy.manifest.nodes, store.manifest.nodes, "the same ranges");
		assert.deepEqual(await storeRecords(copy), sourceRecords(BYTES));
		var packs = fs.readdirSync(path.join(dir, "pack"));
		assert.ok(packs.length >= 3);
		var total = progress[progress.length - 1].split("/")[1];
		assert.equal(progress[progress.length - 1], total + "/" + total);
		await copy.deletePoints(await copy.selectBox(BOX));
		var again = await openTiles({ dir: dir });
		assert.equal(again.count, copy.count);
		copy.close(); again.close();
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
		await store.close();
	}
});

test("a damaged or short pack is BAD_STORE, naming the tile and the pack", async function () {
	var map = new Map(), store = await build({ memory: map });
	var k = Object.keys(store.manifest.nodes).filter(function (key) { return store.manifest.nodes[key].pack; })[0], n = store.manifest.nodes[k];
	map.set(n.pack, map.get(n.pack).slice(0, n.at + 8));
	await assert.rejects(store.readTile(k), function (e) { return e.code === "BAD_STORE" && e.message.indexOf(n.pack) >= 0 && e.message.indexOf(k) >= 0; });
	map.set(n.pack, new Uint8Array(n.at + n.size));
	await assert.rejects(store.readTile(k), function (e) { return e.code === "BAD_STORE" && /damaged/.test(e.message) && e.message.indexOf(n.pack) >= 0; });
	await store.close();
});

for (var threads of [1, 2]) {
	(function (threads) {
		test("an abort in the tiles step leaves nothing behind (threads " + threads + ")", async function () {
			var root = createFakeRoot("root"), map = new Map(), ac = new AbortController(), seen = 0;
			var onProgress = function (p) { if (p.phase === "tiles" && p.done >= 1 && ++seen === 1) ac.abort(); };
			await assert.rejects(build({ opfs: "cut", root: root }, { compress: true, threads: threads, signal: ac.signal, onProgress: onProgress }), function (e) { return e.code === "ABORTED"; });
			assert.ok(seen >= 1, "it reached the tiles step");
			assert.deepEqual(await listTiles({ root: root }), []);
			var tilesDir = await root.getDirectoryHandle("las-tiles");
			var left = [];
			for await (var h of tilesDir.values()) left.push(h.name);
			assert.deepEqual(left, [], "no folder left");
			ac = new AbortController(); seen = 0;
			await assert.rejects(build({ memory: map }, { threads: threads, signal: ac.signal, onProgress: onProgress }), function (e) { return e.code === "ABORTED"; });
			assert.equal(map.size, 0);
		});
	})(threads);
}

test("decodeTile reads the tile version layout 1 wrote; a store's tile files still carry version 1", async function () {
	var map = new Map(), store = await build({ memory: map });
	var k = Object.keys(store.manifest.nodes)[0], n = store.manifest.nodes[k];
	var bytes = n.pack ? map.get(n.pack).subarray(n.at, n.at + n.size) : map.get(tileName(k, n.gen));
	assert.equal(new DataView(bytes.buffer, bytes.byteOffset).getUint16(4, true), 1);
	assert.equal(decodeTile(bytes, [], k).count, n.count);
	await store.close();
});

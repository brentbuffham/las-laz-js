// src/tiles/parallelStore.js
//==========================================================
// findFragmentsParallel and findFacetsParallel on a tile store: the
// cloud is never read whole. Work tiles are cut from the store's box
// on its two widest axes; each worker opens the store itself and reads
// its tile and the overlap at full density (regionJobs.js). This thread
// keeps one label a point, per node (4 bytes a point), the fragments or
// facets, and the plan grid. The labels come back per node
// ({ key: Uint32Array }, the node's point order), and with column they
// are written to the store as an added u32 column (where the store's
// edits run: a Worker for OPFS). A store in memory, or threads 1, runs
// its tiles here, one by one. Memory: this thread about 6.5 bytes a
// point (59.7 M points: 386 MB); each worker about 0.3 GB, so threads
// defaults to 8 here (59.7 M: 8 threads 119 s, 3 GB; 16 threads 86 s,
// 5.2 GB; 4 threads 175 s, 1.8 GB).
// Fragments: kept from the tile whose core holds the centroid; a core
// tile's claim on a point holds over another's; a copy across a seam
// left with under half its points goes. Facets: each point takes its
// core tile's facet; pieces of one face in neighbouring tiles meet in
// a seam cell (maxDistance wide along the shared core edge) within
// maxAngle and twice the plane distance, and are joined; a joined facet
// is measured from its pieces' plane sums, its area their areas' sum,
// its outline the largest piece's (all in outlineParts).
//==========================================================

import { LasError, ERROR_CODES } from "../errors.js";
import { sharedBar } from "../progressBar.js";
import { createLazPool, defaultThreads } from "../laz/pool.js";
import { storeNodes, nodesMeeting, readRegion } from "./region.js";
import { REGION_JOBS } from "./regionJobs.js";
import { pointSpacing } from "../fragments/spacing.js";
import { resultFields } from "../fragments/resolution.js";
import { estimateNoise, smallestEigen } from "../ops/normals.js";
import { checkFacetOptions } from "../facets/findFacets.js";
import { poleOf, orientationOf } from "../facets/orientation.js";
import { makePolygonTest } from "../ops/polygon.js";
import { errorOf } from "../workerError.js";

var STORE_THREADS = 8, SAMPLE_POINTS = 200000, SAMPLE_MIN = 1000, TILE_POINTS = 500000, CELL_SPACINGS = 1.5, MAX_CELLS = 6e7, D = Math.PI / 180;
var MIN = ["minX", "minY", "minZ"], MAX = ["maxX", "maxY", "maxZ"];
var FACET_ONLY = ["maxDistance", "k", "normals", "facetOptions", "concaveAngle", "surfaceDistance", "viewpoint", "fill", "fillDistance"];
var STRIP = ["onProgress", "signal", "threads", "tile", "overlap", "normals", "keepNormals", "column", "localOrigin", "tilePoints", "dropColumns", "polygon", "outside"];

function bad(message) { return new LasError(ERROR_CODES.INVALID_ARGUMENT, message); }
function stopped() { return new LasError(ERROR_CODES.ABORTED, "the run was stopped"); }
function strip(opts) { var o = {}; Object.keys(opts).forEach(function (k) { if (STRIP.indexOf(k) < 0) o[k] = opts[k]; }); return o; }

/** Whether a parallel run's first argument is a tile store rather than point columns. */
export function isTileStore(x) { return !!x && typeof x === "object" && !!x.manifest && typeof x.readTile === "function"; }

// the run's frame and tiles: the store's box, its two widest axes, the origin, the spacing sample, the cores.
// poly (makePolygonTest, world x / y): the box is the nodes meeting the polygon's box, clipped to it, on x and y; a
// tile that misses the polygon reads nothing. n then counts the points of those nodes (more than the polygon holds).
export async function layout(store, opts, threads, M, poly) {
	var nodes = storeNodes(store.manifest), n = 0, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
	var pbox = poly ? [poly.minX, poly.maxX, poly.minY, poly.maxY] : null, meets = poly ? new Set(nodesMeeting(nodes, [0, 1], pbox)) : null;
	nodes.counts.forEach(function (c, i) { if (!meets || meets.has(i)) n += c; });
	nodes.boxes.forEach(function (b, i) { if (meets && !meets.has(i)) return; for (var a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], b[MIN[a]]); hi[a] = Math.max(hi[a], b[MAX[a]]); } });
	if (poly && n) { lo[0] = Math.max(lo[0], poly.minX); hi[0] = Math.min(hi[0], poly.maxX); lo[1] = Math.max(lo[1], poly.minY); hi[1] = Math.min(hi[1], poly.maxY); }
	if (!n || lo[0] > hi[0] || lo[1] > hi[1]) return { n: 0, nodes: nodes };
	var axes = poly ? [0, 1] : [0, 1, 2].sort(function (p, q) { return (hi[q] - lo[q]) - (hi[p] - lo[p]); }).slice(0, 2);
	var origin = opts.localOrigin || { x: (lo[0] + hi[0]) / 2, y: (lo[1] + hi[1]) / 2, z: (lo[2] + hi[2]) / 2 };
	var u0 = lo[axes[0]], v0 = lo[axes[1]], du = Math.max(hi[axes[0]] - u0, 1e-9), dv = Math.max(hi[axes[1]] - v0, 1e-9);
	// samples at full density in a 3 x 3 spread: the spacing is their median (one patch reads a scan's local density,
	// not its own); the middle one (or the fullest) for the plane distance
	var side = Math.sqrt(du * dv * Math.min(1, SAMPLE_POINTS / 9 / n)), spacings = [], sample = null;
	for (var sv = 1; sv <= 5; sv += 2) for (var su = 1; su <= 5; su += 2) {
		var cu = u0 + du * su / 6, cv = v0 + dv * sv / 6, sbox = [cu - side / 2, cu + side / 2, cv - side / 2, cv + side / 2];
		var part = await readRegion(store, nodes.keys, nodesMeeting(nodes, axes, sbox), axes, sbox, origin);
		if (part.count >= SAMPLE_MIN) spacings.push(pointSpacing(part));
		if (!sample || (su === 3 && sv === 3 && part.count >= SAMPLE_MIN) || part.count > sample.count && !(sample.count >= SAMPLE_MIN)) sample = part;
	}
	spacings = spacings.filter(function (s) { return s > 0; }).sort(function (p, q) { return p - q; });
	var spacing = spacings.length ? spacings[Math.floor((spacings.length - 1) / 2)] : NaN;
	var tilePoints = opts.tilePoints === undefined ? TILE_POINTS : opts.tilePoints;
	if (!(tilePoints > 0)) throw bad("tilePoints must be a positive number, not " + JSON.stringify(opts.tilePoints));
	var T = opts.tile !== undefined ? opts.tile : Math.max(4 * M, Math.min(Math.sqrt(du * dv / (2 * threads)), Math.sqrt(du * dv * tilePoints / n)));
	var NU = Math.max(1, Math.ceil(du / T)), NV = Math.max(1, Math.ceil(dv / T)), tiles = [];
	for (var tv = 0; tv < NV; tv++) for (var tu = 0; tu < NU; tu++) {
		var core = [tu ? u0 + tu * T : -Infinity, tu < NU - 1 ? u0 + (tu + 1) * T : Infinity, tv ? v0 + tv * T : -Infinity, tv < NV - 1 ? v0 + (tv + 1) * T : Infinity];
		var box = [Math.max(u0, u0 + tu * T) - M, Math.min(u0 + du, u0 + (tu + 1) * T) + M, Math.max(v0, v0 + tv * T) - M, Math.min(v0 + dv, v0 + (tv + 1) * T) + M];
		// a tile that misses the polygon reads nothing (it keeps its place: the facet seams are joined by tile number)
		var which = poly && !boxMeetsPolygon(box, poly.points) ? [] : nodesMeeting(nodes, axes, box), w = 0;
		which.forEach(function (i) { w += nodes.counts[i]; });
		tiles.push({ tu: tu, tv: tv, core: core, box: box, which: which, weight: w });
	}
	return { n: n, nodes: nodes, axes: axes, origin: origin, u0: u0, v0: v0, du: du, dv: dv, T: T, NU: NU, NV: NV, tiles: tiles, sample: sample, spacing: spacing, meets: meets };
}

// whether a box [x0, x1, y0, y1] and a polygon (flat x, y) share any ground: a vertex in the box, a box corner in the
// polygon, or an edge crossing a side of the box
function boxMeetsPolygon(b, p) {
	var n = p.length / 2, i, j;
	for (i = 0; i < n; i++) if (p[2 * i] >= b[0] && p[2 * i] <= b[1] && p[2 * i + 1] >= b[2] && p[2 * i + 1] <= b[3]) return true;
	function inPoly(x, y) { var c = false; for (var a = 0, z = n - 1; a < n; z = a++) { var ay = p[2 * a + 1], zy = p[2 * z + 1]; if ((ay > y) !== (zy > y) && x < (p[2 * z] - p[2 * a]) * (y - ay) / (zy - ay) + p[2 * a]) c = !c; } return c; }
	if (inPoly(b[0], b[2]) || inPoly(b[1], b[2]) || inPoly(b[0], b[3]) || inPoly(b[1], b[3])) return true;
	function cross(ax, ay, bx, by, cx, cy, dx, dy) {
		function s(px, py, qx, qy, rx, ry) { var v = (qx - px) * (ry - py) - (qy - py) * (rx - px); return v > 0 ? 1 : v < 0 ? -1 : 0; }
		return s(ax, ay, bx, by, cx, cy) * s(ax, ay, bx, by, dx, dy) <= 0 && s(cx, cy, dx, dy, ax, ay) * s(cx, cy, dx, dy, bx, by) <= 0;
	}
	var sides = [[b[0], b[2], b[1], b[2]], [b[1], b[2], b[1], b[3]], [b[1], b[3], b[0], b[3]], [b[0], b[3], b[0], b[2]]];
	for (i = 0, j = n - 1; i < n; j = i++) for (var k = 0; k < 4; k++) { var e = sides[k]; if (cross(p[2 * j], p[2 * j + 1], p[2 * i], p[2 * i + 1], e[0], e[1], e[2], e[3])) return true; }
	return false;
}

// run every tile: in the pool (the store opened in each worker), or here; apply(result, tile number) as each ends
export async function runAll(store, L, opts, threads, op, task, apply) {
	var where = store.where, shareable = where && (where.opfs !== undefined || where.dir !== undefined), signal = opts.signal;
	var pool = threads > 1 && shareable && L.tiles.length > 1 ? await createLazPool(Math.min(threads, L.tiles.length)) : null;
	var share = new Float64Array(L.tiles.length), total = 0, last = -1, run = Math.random().toString(36).slice(2);
	L.tiles.forEach(function (t) { total += t.weight; });
	function report(i, f) {
		share[i] = Math.max(share[i], Math.min(1, f));
		if (!opts.onProgress) return;
		var done = 0;
		for (var k = 0; k < share.length; k++) done += share[k] * L.tiles[k].weight;
		if (done - last >= 0.01 * total || done >= total) { last = done; opts.onProgress(done, total); }
	}
	if (opts.onProgress) opts.onProgress(0, total);
	var abort = function () { if (pool) pool.close(); };
	if (signal) signal.addEventListener("abort", abort);
	try {
		if (pool) {
			await Promise.all(L.tiles.map(function (t, i) {
				return pool.region(op, Object.assign(task(t), { keys: L.nodes.keys }), where, run, function (f) { report(i, f); }).catch(function (e) { throw onTile(e, op, i, L); }).then(function (r) { return Promise.resolve(apply(r, i)).then(function () { report(i, 1); }); });
			}));
		} else {
			for (var i = 0; i < L.tiles.length; i++) {
				if (signal && signal.aborted) throw stopped();
				var t = Object.assign(task(L.tiles[i]), { keys: L.nodes.keys }), k = i;
				t.onProgress = function (d, n) { report(k, n ? d / n : 1); };
				var r;
				try { r = await REGION_JOBS[op](store, t); } catch (e) { throw onTile(e, op, i, L); }
				await apply(r, i);
				report(i, 1);
			}
		}
		if (signal && signal.aborted) throw stopped();
		return pool ? Math.min(threads, L.tiles.length) : 1;
	} catch (err) {
		throw signal && signal.aborted ? stopped() : err;
	} finally {
		if (signal) signal.removeEventListener("abort", abort);
		if (pool) pool.close();
	}
}

// a tile's failure names the step, the tile and its points (a worker that ran out of memory says only "Array buffer
// allocation failed"); a stop stays a stop
function onTile(e, op, i, L) {
	if (e && e.code === ERROR_CODES.ABORTED) return e;
	var what = op.replace(/Region$/, "") + " on work tile " + (i + 1) + " of " + L.tiles.length + " (about " + L.tiles[i].weight.toLocaleString("en") + " points read with its overlap)";
	var msg = errorOf(e).message;   // an error the library did not raise (memory ran out here) with its top frames
	var out = new LasError(e && e.code && ERROR_CODES[e.code] ? e.code : ERROR_CODES.UNSUPPORTED, what + ": " + msg);
	if (e && e.stack) out.cause = e;
	return out;
}

function median(a) { a.sort(function (p, q) { return p - q; }); return a.length ? a[Math.floor((a.length - 1) / 2)] : NaN; }
// a run with a polygon: labels only for the nodes meeting its box (the others are all outside)
function labelArrays(L) { return L.nodes.counts.map(function (c, i) { return !L.meets || L.meets.has(i) ? new Uint32Array(c) : null; }); }
function byTile(L, labels) { var out = {}; L.nodes.keys.forEach(function (k, i) { if (labels[i]) out[k] = labels[i]; }); return out; }
// with a polygon and outside: a mark a point the run covered (in a core, inside the polygon); then the rest take outside
function insideArrays(L, poly, outside) { return poly && outside ? L.nodes.counts.map(function (c, i) { return L.meets.has(i) ? new Uint8Array(c) : null; }) : null; }
function markInside(inside, r) { if (inside && r.inNode) for (var q = 0; q < r.inNode.length; q++) inside[r.inNode[q]][r.inIndex[q]] = 1; }
function fillOutside(labels, inside, outside) {
	if (!inside) return;
	labels.forEach(function (lab, i) { if (!lab) return; var ins = inside[i]; for (var j = 0; j < lab.length; j++) if (!ins[j]) lab[j] = outside; });
}

// With a column to write, onProgress is one bar (total 1000): the regions first, then the write. Returns the options for
// runAll, those for the column write, and finish() to end the bar.
function barred(opts) {
	if (!opts.onProgress || !opts.column) return { run: opts, write: { threads: opts.threads, signal: opts.signal }, finish: function () {} };
	var bar = sharedBar(opts.onProgress), RUN = 0.85;
	return {
		run: Object.assign({}, opts, { onProgress: bar.sub(0, RUN) }),
		write: { threads: opts.threads, signal: opts.signal, onProgress: function (e) { bar.at(RUN + (1 - RUN) * (e.total ? e.done / e.total : 1)); } },
		finish: function () { bar.at(1); }
	};
}

// the labels as an added u32 column of the store (made, or set again), and dropColumns gone, in ONE pass over the nodes
// (it was addColumn then setColumn: two whole-store rewrites, and a third when the caller then dropped the last run's)
// fill: what the nodes out of byTile take (a polygon run: its outside value; a node of an existing column is set to it)
async function writeColumn(store, name, out, drop, wopts, fill) {
	var has = store.manifest.columns.filter(function (c) { return c.name === name; })[0];
	if (has && has.type !== "u32") throw bad("column " + name + " is taken by an added " + has.type + " column; give another name");
	if (has && fill !== undefined) {
		// an existing column: the nodes the run did not cover are set to the fill too (writeColumn keeps them otherwise)
		Object.keys(store.manifest.nodes).forEach(function (k) { if (!out[k] && store.manifest.nodes[k].count) out[k] = new Uint32Array(store.manifest.nodes[k].count).fill(fill); });
	}
	await store.writeColumn(name, "u32", out, { drop: drop, fill: fill, signal: wopts.signal, onProgress: wopts.onProgress });
}

export async function common(store, opts, name) {
	if (opts === undefined || opts === null || typeof opts !== "object") throw bad(name + " needs options");
	// each worker's heap grows to about 0.3 GB on a run and keeps it: 8 by default (about 3 GB), more when asked
	var threads = opts.threads === undefined ? Math.min(STORE_THREADS, await defaultThreads()) : opts.threads;
	if (!Number.isInteger(threads) || threads < 1) throw bad("threads must be a whole number >= 1, not " + JSON.stringify(opts.threads));
	if (opts.tile !== undefined && !(typeof opts.tile === "number" && opts.tile > 0 && isFinite(opts.tile))) throw bad("tile must be a positive distance, not " + JSON.stringify(opts.tile));
	if (opts.column !== undefined && (typeof opts.column !== "string" || !opts.column)) throw bad("column must be a column name, not " + JSON.stringify(opts.column));
	if (opts.dropColumns !== undefined) {
		if (!opts.column) throw bad("dropColumns needs column: they are dropped in the edit that writes it");
		if (!Array.isArray(opts.dropColumns) || !opts.dropColumns.every(function (c) { return typeof c === "string" && c; })) throw bad("dropColumns must be an array of added column names, not " + JSON.stringify(opts.dropColumns));
		var added = store.manifest.columns.map(function (c) { return c.name; });
		opts.dropColumns.forEach(function (c) {
			if (added.indexOf(c) < 0) throw bad("dropColumns names " + JSON.stringify(c) + ", which is not an added column of the store");
			if (c === opts.column) throw bad("dropColumns cannot name column (" + c + "): it is the one written");
		});
	}
	if (opts.normals !== undefined) throw bad("normals cannot be given for a run on a tile store (each tile makes its own)");
	if (opts.outside !== undefined) {
		if (opts.polygon === undefined) throw bad("outside needs polygon: it is the label of the points outside it");
		if (!Number.isInteger(opts.outside) || opts.outside < 0 || opts.outside > 0xffffffff) throw bad("outside must be a whole number 0 to 4294967295, not " + JSON.stringify(opts.outside));
	}
	if (opts.signal && opts.signal.aborted) throw stopped();
	return threads;
}

// opts.polygon: the run's area (world x, y), checked; null without one
function polygonOf(opts) { return opts.polygon === undefined || opts.polygon === null ? null : makePolygonTest(opts.polygon); }

/**
 * findFragmentsParallel on a tile store (see the banner).
 * @param {object} store - an open TileStore.
 * @param {object} opts - findFragments' options, and threads, tile, overlap, tilePoints (about how many points a tile's core
 *   holds, default 500,000: each worker holds its tile and the overlap, about 100 bytes a point while it runs), localOrigin (the frame of the results; default the store box's centre), column (write the
 *   labels to this added column, in one pass over the nodes), dropColumns (added columns removed in that same edit: the
 *   previous run's), polygon (world [x0, y0, x1, y1, ...]: the run covers only the points inside it, as selectPolygon,
 *   still tile by tile - no point limit; the tiles are laid on x and y), outside (with polygon: the label of every point
 *   outside it, default 0), onProgress, signal.
 * @returns {Promise<object>} findFragments' result without fragment (its labels are byTile: { key: Uint32Array }; with
 *   polygon only the nodes meeting its box are listed, the others all outside) plus origin, points (the points run on),
 *   tiles, threads; facets null; measure for measureFragmentsOnStore; each fragment's box ([u0, u1, v0, v1],
 *   world, on measure.areas.axes: its points' plan box).
 */
export async function fragmentsOnStore(store, opts) {
	var threads = await common(store, opts, "findFragmentsParallel"), method = opts.method === undefined ? "facets" : opts.method, poly = polygonOf(opts);
	var rr = opts.reliefRadius === undefined ? 1 : opts.reliefRadius;
	var M = opts.overlap === undefined ? Math.max(2.5, rr + 1.5) : opts.overlap;
	if (!(typeof M === "number" && M >= 0 && isFinite(M))) throw bad("overlap must be a distance >= 0, not " + JSON.stringify(opts.overlap));
	var L = await layout(store, opts, threads, M, poly);
	if (!L.n) {
		if (opts.column) await writeColumn(store, opts.column, {}, opts.dropColumns, { signal: opts.signal }, poly ? opts.outside || 0 : undefined);
		return resultFields({ byTile: {}, fragments: [], surfaceArea: 0, unassignedArea: 0, method: method, facets: null, planeDistance: NaN, origin: null, points: 0, tiles: 0, threads: 1 }, NaN, { sensor: opts.sensor, floorFactor: opts.floorFactor });
	}
	var spacing = opts.spacing !== undefined ? opts.spacing : L.spacing;
	if (!(spacing > 0)) throw bad("the store is too sparse to measure its point spacing; give spacing");
	var px = CELL_SPACINGS * spacing, GW = Math.floor(L.du / px) + 1, GH = Math.floor(L.dv / px) + 1;
	while (GW * GH > MAX_CELLS) { px *= 2; GW = Math.floor(L.du / px) + 1; GH = Math.floor(L.dv / px) + 1; }
	var grid = { px: px, u0: L.u0, v0: L.v0, W: GW, H: GH }, hit = new Uint8Array(GW * GH), held = new Uint8Array(GW * GH);
	var labels = labelArrays(L), kept = [], planeDistances = [], outlineCells = [], surfaceDistances = [], cell = NaN, sideOn = false, tileOpts = Object.assign(strip(opts), { spacing: spacing });
	var inside = insideArrays(L, poly, opts.outside), points = 0;
	var bars = barred(opts);
	var ran = await runAll(store, L, bars.run, threads, "fragmentsRegion", function (t) {
		return { which: t.which, axes: L.axes, box: t.box, core: t.core, origin: L.origin, opts: tileOpts, grid: grid, polygon: poly ? Array.from(poly.points) : null, mark: !!inside };
	}, function (r) {
		points += r.inCore;
		markInside(inside, r);
		var base = kept.length;
		r.kept.forEach(function (f) { kept.push(f); });
		for (var q = 0; q < r.gid.length; q++) {
			var lab = labels[r.node[q]], ix = r.index[q];
			if (r.core[q] || !lab[ix]) lab[ix] = base + r.gid[q];   // a core tile's claim holds over another's
		}
		if (r.win) for (var wv = 0; wv < r.win.H; wv++) for (var wu = 0; wu < r.win.W; wu++) {
			var c = r.win.hit[wv * r.win.W + wu];
			if (!c) continue;
			var g = (r.win.v0 + wv) * GW + r.win.u0 + wu;
			hit[g] = 1; if (r.win.held[wv * r.win.W + wu]) held[g] = 1;
		}
		if (r.planeDistance > 0) planeDistances.push(r.planeDistance);
		if (r.outlineCell > 0) outlineCells.push(r.outlineCell);
		if (r.surfaceDistance > 0) surfaceDistances.push(r.surfaceDistance);
		if (r.cell > 0) cell = r.cell;
		if (r.sideOn) sideOn = true;
	});
	// copies across a seam: a fragment left with under half its points goes; then ids by size
	var have = new Uint32Array(kept.length + 1), i, k;
	labels.forEach(function (lab) { if (lab) for (var j = 0; j < lab.length; j++) if (lab[j]) have[lab[j]]++; });
	var live = [];
	kept.forEach(function (f, q) { if (have[q + 1] >= 0.5 * f.count) live.push({ f: f, g: q + 1 }); });
	live.sort(function (p, q) { return q.f.size - p.f.size || q.f.count - p.f.count || p.g - q.g; });
	var newId = new Uint32Array(kept.length + 1), fragments = live.map(function (e, q) { newId[e.g] = q + 1; return Object.assign({}, e.f, { id: q + 1 }); });
	labels.forEach(function (lab) { if (lab) for (var j = 0; j < lab.length; j++) if (lab[j]) lab[j] = newId[lab[j]]; });
	fillOutside(labels, inside, opts.outside);
	var cells = 0, none = 0;
	for (k = 0; k < hit.length; k++) if (hit[k]) { cells++; if (!held[k]) none++; }
	// for measureFragmentsOnStore: the plan grid (world) exactly, the results' frame; a facet rock's outline cell and pile scale, the tiles' median
	var measure = { method: method, minPoints: opts.minPoints === undefined ? 50 : opts.minPoints, cell: method === "facets" ? NaN : cell,
		outlineCell: median(outlineCells), surfaceDistance: median(surfaceDistances), viewpoint: opts.viewpoint || null, origin: L.origin,
		areas: { px: px, u0: L.u0, v0: L.v0, W: GW, H: GH, axes: L.axes.slice(), world: true } };
	var out = { byTile: byTile(L, labels), fragments: fragments, surfaceArea: cells * px * px, unassignedArea: none * px * px, method: method, facets: null,
		planeDistance: median(planeDistances), origin: L.origin, measure: measure, points: points };
	if (method !== "facets") out.cell = cell;
	if (method === "hybrid") { out.fromWatershed = 0; for (i = 0; i < fragments.length; i++) if (fragments[i].from === "watershed") out.fromWatershed++; out.fromFacets = fragments.length - out.fromWatershed; }
	var given = { sideOn: sideOn, sensor: opts.sensor, floorFactor: opts.floorFactor };
	if (method !== "watershed" && opts.maxDistance !== undefined) given.maxDistance = opts.maxDistance;
	if (method === "watershed") given.ignored = FACET_ONLY.filter(function (key) { return opts[key] !== undefined; });
	if (opts.column) await writeColumn(store, opts.column, out.byTile, opts.dropColumns, bars.write, poly ? opts.outside || 0 : undefined);
	bars.finish();
	return Object.assign(resultFields(out, spacing, given), { tiles: L.tiles.length, threads: ran });
}

/**
 * findFacetsParallel on a tile store (see the banner).
 * @param {object} store - an open TileStore.
 * @param {object} opts - findFacets' options, and threads, tile, overlap, tilePoints, localOrigin, column, dropColumns, polygon,
 *   outside (as fragmentsOnStore), onProgress, signal.
 * @returns {Promise<object>} findFacets' result without facet (byTile: { key: Uint32Array }) plus origin, points, tiles,
 *   threads; a joined facet has outlineParts.
 */
export async function facetsOnStore(store, opts) {
	var threads = await common(store, opts, "findFacetsParallel"), poly = polygonOf(opts);
	var o = checkFacetOptions({ count: 0, x: [], y: [], z: [] }, Object.assign({}, opts, { normals: undefined }));
	var M = opts.overlap === undefined ? Math.max(0.5, 5 * o.maxDistance) : opts.overlap;
	if (!(typeof M === "number" && M >= 0 && isFinite(M))) throw bad("overlap must be a distance >= 0, not " + JSON.stringify(opts.overlap));
	var L = await layout(store, opts, threads, M, poly);
	if (!L.n) {
		if (opts.column) await writeColumn(store, opts.column, {}, opts.dropColumns, { signal: opts.signal }, poly ? opts.outside || 0 : undefined);
		return { byTile: {}, facets: [], planeDistance: NaN, origin: null, points: 0, tiles: 0, threads: 1 };
	}
	var pd = o.planeDistance;
	if (pd === undefined) { var noise = estimateNoise(L.sample, { k: o.k, maxDistance: o.maxDistance }); pd = noise > 0 ? 3 * noise : o.maxDistance / 10; }
	var tileOpts = Object.assign(strip(opts), { planeDistance: pd }), labels = labelArrays(L), pieces = [], ofTile = [];
	var inside = insideArrays(L, poly, opts.outside), points = 0;
	var bars = barred(opts);
	var ran = await runAll(store, L, bars.run, threads, "facetsRegion", function (t) {
		return { which: t.which, axes: L.axes, box: t.box, core: t.core, origin: L.origin, opts: tileOpts, seam: o.maxDistance, polygon: poly ? Array.from(poly.points) : null, mark: !!inside };
	}, function (r, ti) {
		points += r.inCore;
		markInside(inside, r);
		var base = pieces.length;
		for (var f = 1; f < r.parts.length; f++) pieces.push({ facet: r.facets[f - 1], part: r.parts[f], tile: ti });
		ofTile[ti] = { base: base, n: r.parts.length - 1 };
		for (var q = 0; q < r.fid.length; q++) labels[r.node[q]][r.index[q]] = base + r.fid[q];
	});
	// join the pieces of one face across each shared core edge (east, north)
	var parent = new Uint32Array(pieces.length + 1), cosA = Math.cos(o.maxAngle * D), i, j;
	for (i = 0; i <= pieces.length; i++) parent[i] = i;
	function find(a) { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; }
	function join(ta, tb, ea, eb) {
		if (!ofTile[ta] || !ofTile[tb]) return;
		var cells = new Map(), A = ofTile[ta], B = ofTile[tb];
		for (j = 1; j <= B.n; j++) {
			var sb = pieces[B.base + j - 1].part.seams[eb];
			for (var s = 0; s < sb.length; s += 5) { var list = cells.get(sb[s]); if (!list) cells.set(sb[s], list = []); list.push([B.base + j, sb[s + 1], sb[s + 2], sb[s + 3]]); }
		}
		for (j = 1; j <= A.n; j++) {
			var pa = pieces[A.base + j - 1], sa = pa.part.seams[ea], na = pa.facet.normal;
			for (var t = 0; t < sa.length; t += 5) for (var dc = -1; dc <= 1; dc++) {
				var hits = cells.get(sa[t] + dc);
				if (!hits) continue;
				hits.forEach(function (h) {
					var nb = pieces[h[0] - 1].facet.normal;
					if (Math.abs(na[0] * nb[0] + na[1] * nb[1] + na[2] * nb[2]) < cosA) return;
					if (Math.abs(na[0] * (h[1] - sa[t + 1]) + na[1] * (h[2] - sa[t + 2]) + na[2] * (h[3] - sa[t + 3])) > 2 * pd) return;
					var ra = find(A.base + j), rb = find(h[0]);
					if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
				});
			}
		}
	}
	for (var tv = 0; tv < L.NV; tv++) for (var tu = 0; tu < L.NU; tu++) {
		var ti = tv * L.NU + tu;
		if (tu + 1 < L.NU) join(ti, ti + 1, "u1", "u0");
		if (tv + 1 < L.NV) join(ti, ti + L.NU, "v1", "v0");
	}
	// the joined facets: one piece whole is its tile's facet; else measured from the pieces' sums
	var groups = new Map();
	for (i = 1; i <= pieces.length; i++) { if (!pieces[i - 1].part.count) continue; var rt = find(i), gr = groups.get(rt); if (!gr) groups.set(rt, gr = []); gr.push(i); }
	var found = [], cov = new Float64Array(6), eig = new Float64Array(5);
	groups.forEach(function (ids, rt) {
		if (ids.length === 1 && pieces[ids[0] - 1].part.whole) { found.push({ rt: rt, f: Object.assign({}, pieces[ids[0] - 1].facet) }); return; }
		var c = 0, S = [0, 0, 0, 0, 0, 0, 0, 0, 0], area = 0, parts = [], big = null;
		ids.forEach(function (id) {
			var p = pieces[id - 1].part;
			c += p.count; for (var q = 0; q < 9; q++) S[q] += p.sums[q]; area += p.area;
			var ol = p.whole ? pieces[id - 1].facet.outline : p.outline;
			if (ol) { parts.push(ol); if (!big || p.area > big.area) big = { area: p.area, outline: ol }; }
		});
		if (c < o.minPoints || area < o.minArea) return;
		var cx = S[0] / c, cy = S[1] / c, cz = S[2] / c;
		cov[0] = S[3] / c - cx * cx; cov[1] = S[4] / c - cx * cy; cov[2] = S[5] / c - cx * cz; cov[3] = S[6] / c - cy * cy; cov[4] = S[7] / c - cy * cz; cov[5] = S[8] / c - cz * cz;
		if (!smallestEigen(cov, eig)) return;
		var nrm = poleOf([eig[0], eig[1], eig[2]]), or = orientationOf(nrm);
		found.push({ rt: rt, f: { count: c, normal: nrm, centroid: [cx, cy, cz], dip: or.dip, dipDirection: or.dipDirection, area: area, rms: Math.sqrt(Math.max(0, eig[3])), outline: big ? big.outline : new Float64Array(0), outlineParts: parts } });
	});
	found.sort(function (a, b) { return b.f.area - a.f.area || a.rt - b.rt; });
	var idOf = new Uint32Array(pieces.length + 1);
	var facets = found.map(function (e, w) { idOf[e.rt] = w + 1; return Object.assign(e.f, { id: w + 1 }); });
	labels.forEach(function (lab) { if (lab) for (var q = 0; q < lab.length; q++) if (lab[q]) lab[q] = idOf[find(lab[q])]; });
	fillOutside(labels, inside, opts.outside);
	var out = { byTile: byTile(L, labels), facets: facets, planeDistance: pd, origin: L.origin, points: points, tiles: L.tiles.length, threads: ran };
	if (opts.column) await writeColumn(store, opts.column, out.byTile, opts.dropColumns, bars.write, poly ? opts.outside || 0 : undefined);
	bars.finish();
	return out;
}

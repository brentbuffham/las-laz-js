// test/fragments/lidarFloor.test.js
//==========================================================
// The floor of a LiDAR cloud (0.23.0, from a 2 cm LiDAR muckpile scan). The 30-spacing floor was scored on
// photogrammetry (S4_250_403, ODM), where the seams
// between rocks are smoothed away. A scanner measures them, so its floor is what the segmenter can hold:
// floorFactor (1.5) x the equivalent diameter of a minPoints rock, spacing x sqrt(4 minPoints / pi).
//
// Oracles (hand arithmetic, not the code):
//   spacing 0.023, minPoints 50:  sqrt(200 / pi) = 7.978846; x 0.023 = 0.1835135; x 1.5 = 0.275270
//   spacing 0.023, minPoints 100: sqrt(400 / pi) = 11.283792; x 0.023 = 0.2595272; x 1.5 = 0.389291
//   spacing 0.023, minPoints 50, factor 2: 2 x 0.1835135 = 0.367027
//   LiDAR tiers by the floor: under 0.3 fine, under 0.6 coarse, under 1.0 oversize, else unresolved.
//==========================================================
/* prettier-ignore-file */
import { test } from "node:test";
import assert from "node:assert/strict";
import { findFragments } from "../../src/fragments/findFragments.js";
import { floorOf, resolutionOf, resultFields } from "../../src/fragments/resolution.js";
import { rockPile } from "../helpers/rocks.js";

function close(a, b, tol, what) { assert.ok(Math.abs(a - b) <= tol, (what || "") + " " + a + " vs " + b); }
function empty() { return { fragments: [], surfaceArea: 0, unassignedArea: 0, measure: { minPoints: 50 } }; }

test("floorOf: photogrammetry (and no sensor) keeps the scored 30 spacings", function () {
	close(floorOf(0.023), 0.69, 1e-12);
	close(floorOf(0.023, { sensor: "photogrammetry", minPoints: 50 }), 0.69, 1e-12);
});

test("floorOf: LiDAR is 1.5 x the smallest rock the segmenter holds", function () {
	close(floorOf(0.023, { sensor: "lidar", minPoints: 50 }), 0.275270, 1e-6, "mp 50");
	close(floorOf(0.023, { sensor: "lidar", minPoints: 100 }), 0.389291, 1e-6, "mp 100");
	close(floorOf(0.023, { sensor: "lidar", minPoints: 50, floorFactor: 2 }), 0.367027, 1e-6, "factor 2");
});

test("resolutionOf: LiDAR tiers follow the floor, photogrammetry the spacing", function () {
	assert.equal(resolutionOf(0.023), "coarse");                                          // photogrammetry, unchanged
	assert.equal(resolutionOf(0.023, { sensor: "lidar", minPoints: 50 }), "fine");        // floor 0.275
	assert.equal(resolutionOf(0.023, { sensor: "lidar", minPoints: 100 }), "coarse");     // floor 0.389
	assert.equal(resolutionOf(0.05, { sensor: "lidar", minPoints: 50 }), "coarse");       // 1.5 x 0.05 x 7.979 = 0.598
	assert.equal(resolutionOf(0.06, { sensor: "lidar", minPoints: 50 }), "oversize");     // 1.5 x 0.06 x 7.979 = 0.718
	assert.equal(resolutionOf(0.05, { sensor: "lidar", minPoints: 200 }), "unresolved");  // 1.5 x 0.05 x 15.958 = 1.197
});

test("resultFields: a LiDAR run's floor, tier and warning; minPoints read from the run", function () {
	var fr = resultFields(empty(), 0.023, { sensor: "lidar" });
	close(fr.floor, 0.275270, 1e-6);
	assert.equal(fr.resolution, "fine");
	assert.equal(fr.sensor, "lidar");
	assert.ok(fr.warnings.every(function (w) { return ["COARSE", "OVERSIZE_ONLY", "UNRESOLVED"].indexOf(w.code) < 0; }));
	var c = resultFields(Object.assign(empty(), { measure: { minPoints: 100 } }), 0.023, { sensor: "lidar" });
	assert.equal(c.resolution, "coarse");
	var w = c.warnings.filter(function (x) { return x.code === "COARSE"; });
	assert.equal(w.length, 1);
	assert.ok(w[0].message.indexOf("0.39") >= 0, w[0].message);
	assert.ok(!/ODM|photogrammetry/i.test(JSON.stringify(c.warnings)), "no photogrammetry advice for a scanner");
});

test("resultFields: no sensor stays exactly as before (30 spacings, spacing tiers)", function () {
	var fr = resultFields(empty(), 0.023, {});
	close(fr.floor, 0.69, 1e-12);
	assert.equal(fr.resolution, "coarse");
	assert.equal(fr.sensor, null);
});

test("findFragments passes sensor and floorFactor through, for every method", function () {
	var pile = rockPile({ count: 12, swebrec: { x50: 0.5, xmax: 1.5, b: 2 }, extent: 3, spacing: 0.02, noise: 0.002, seed: 1 });
	["facets", "watershed", "hybrid"].forEach(function (method) {
		var fr = findFragments(pile.cols, { method: method, sensor: "lidar", floorFactor: 2, minPoints: 50 });
		close(fr.floor, 2 * fr.spacing * Math.sqrt(200 / Math.PI), 1e-12, method);
		assert.equal(fr.sensor, "lidar", method);
		var plain = findFragments(pile.cols, { method: method, minPoints: 50 });
		close(plain.floor, 30 * plain.spacing, 1e-12, method + " plain");
	});
});

test("a bad sensor or floorFactor is refused by name", function () {
	assert.throws(function () { resultFields(empty(), 0.023, { sensor: "sonar" }); }, /sensor/);
	assert.throws(function () { resultFields(empty(), 0.023, { sensor: "lidar", floorFactor: 0 }); }, /floorFactor/);
});

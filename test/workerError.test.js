// test/workerError.test.js
//==========================================================
// A pool worker's error as it crosses to the main thread: the library's
// own (with a code) as it is; any other (a RangeError when memory runs
// out) with its top stack frames, so the message names the step.
//==========================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { errorOf } from "../src/workerError.js";
import { LasError, ERROR_CODES } from "../src/errors.js";

test("an error the library did not raise names where it happened; the library's own stay as they are", function () {
	var e = new RangeError("Array buffer allocation failed");
	e.stack = "RangeError: Array buffer allocation failed\n    at new ArrayBuffer (<anonymous>)\n    at new Uint8Array (<anonymous>)\n" +
		"    at facetOutline (http://localhost:5173/node_modules/las-laz-js/src/facets/outline.js?v=1a2b:61:12)\n" +
		"    at facetFragments (file:///C:/x/src/fragments/findFragments.js:397:15)\n    at Array.forEach (<anonymous>)\n" +
		"    at hybridRun (file:///C:/x/src/fragments/findFragments.js:209:12)\n    at findFragments (file:///C:/x/src/fragments/findFragments.js:155:9)\n    at fragmentsRegion (file:///C:/x/src/tiles/regionJobs.js:95:10)";
	assert.deepEqual(errorOf(e), { code: undefined, message: "Array buffer allocation failed (at facetOutline (outline.js) < facetFragments (findFragments.js) < hybridRun (findFragments.js) < findFragments (findFragments.js))", offset: undefined });
	var own = new LasError(ERROR_CODES.INVALID_ARGUMENT, "k must be 3 or more");
	assert.deepEqual(errorOf(own), { code: "INVALID_ARGUMENT", message: "k must be 3 or more", offset: undefined });
	assert.equal(errorOf("plain").message, "plain");
	var anon = new Error("x"); anon.stack = "Error: x\n    at file:///C:/x/src/laz/chunkWorker.js:90:3";
	assert.equal(errorOf(anon).message, "x (at chunkWorker.js)");
});

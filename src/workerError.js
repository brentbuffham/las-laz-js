// src/workerError.js
//==========================================================
// A pool worker's error as it crosses to the main thread (structured
// clone keeps no stack). Internal.
//==========================================================

// an error as it can cross to the main thread. One the library did not raise itself (a RangeError when memory runs out:
// "Array buffer allocation failed") carries its top stack frames, so the message says which step it was
export function errorOf(err) {
	var msg = err && err.message ? err.message : String(err);
	if (err && !err.code && typeof err.stack === "string") {
		// the frames in script files (not "new ArrayBuffer (<anonymous>)"), innermost first: "facetOutline (outline.js)"
		var at = err.stack.split("\n").filter(function (l) { return /^\s*at .*\.m?js/.test(l); }).slice(0, 4).map(function (l) {
			var f = l.trim().slice(3), file = /([^/\\(]+?\.m?js)/.exec(f)[1];
			return f.indexOf(" (") > 0 ? f.split(" (")[0] + " (" + file + ")" : file;
		});
		if (at.length) msg += " (at " + at.join(" < ") + ")";
	}
	return { code: err && err.code, message: msg, offset: err && err.offset };
}

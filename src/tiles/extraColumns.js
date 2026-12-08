// src/tiles/extraColumns.js
//==========================================================
// buildTiles' extraColumns: a file's extra-bytes field copied into an
// added column as the tiles are built (each node's raw records are at
// hand then), so a store built from a LAZ that carries labels (a KAP's
// cloud, its Fragments run written as extra bytes) has them as a column
// setColumn can edit, at no extra pass over the store. Runs on the
// build's thread or in a pool worker (spec is plain data).
//==========================================================

import { LasError, ERROR_CODES } from "../errors.js";
import { decodeRecords, FIELD_TYPES } from "../read/decodeRecords.js";
import { COLUMN_TYPES } from "./tileFile.js";

function bad(message) { return new LasError(ERROR_CODES.INVALID_ARGUMENT, message); }

/**
 * buildTiles' extraColumns checked against the file: the spec the build (and its workers) extract with, and the
 * manifest's column entries. null for none.
 * @param {object} las - a LasReader
 * @param {Array<{extra: string, name: string, type?: string}>} list
 * @returns {{spec: object, columns: object[]}|null}
 */
export function planExtraColumns(las, list) {
	if (list === undefined || list === null) return null;
	if (!Array.isArray(list)) throw bad("extraColumns must be a list of { extra, name, type }");
	if (!list.length) return null;
	var fields = las.extraBytes || [], extras = fields.map(function (f) { return f.column; }), names = [], cols = [];
	list.forEach(function (c, i) {
		if (!c || typeof c !== "object") throw bad("extraColumns[" + i + "] must be { extra, name, type }");
		var f = fields[extras.indexOf(c.extra)];
		if (!f || f.type === "raw") throw bad("extraColumns[" + i + "].extra " + JSON.stringify(c.extra) + " is not one of the file's typed extra-bytes fields (" + extras.filter(function (e, j) { return fields[j].type !== "raw"; }).join(", ") + ")");
		if (f.k !== 1) throw bad("extraColumns[" + i + "].extra " + c.extra + " holds " + f.k + " values a point; only single values become a column");
		var type = c.type === undefined ? f.type : c.type;
		if (!COLUMN_TYPES[type]) throw bad("extraColumns[" + i + "].type " + JSON.stringify(type) + " is not one of u8, i8, u16, i16, u32, i32, u64, i64, f32, f64");
		var name = c.name;
		if (typeof name !== "string" || !name || name.length > 32 || /[^\x01-\xff]/.test(name)) throw bad("extraColumns[" + i + "].name: a column name is 1 to 32 characters, one byte each");
		if (FIELD_TYPES[name] || extras.indexOf(name) >= 0 || names.indexOf(name) >= 0) throw bad("extraColumns[" + i + "].name " + name + " is taken (a standard field, a file extra column, or named twice)");
		names.push(name);
		cols.push({ extra: c.extra, type: type });
	});
	var used = fields.filter(function (f) { return cols.some(function (c) { return c.extra === f.column; }); });
	return {
		spec: { header: { pointFormat: las.header.pointFormat, recordLength: las.header.recordLength, scale: las.header.scale, offset: las.header.offset }, extraBytes: used, cols: cols },
		columns: names.map(function (n, i) { return { name: n, type: cols[i].type, fill: 0 }; })
	};
}

/** Each column of spec for these raw records (one typed array a column). */
export function extractColumns(records, spec) {
	if (!spec) return [];
	var n = Math.floor(records.length / spec.header.recordLength);
	var got = n ? decodeRecords(records, spec.header, { fields: spec.cols.map(function (c) { return c.extra; }), extraBytes: spec.extraBytes }) : null;
	return spec.cols.map(function (c) {
		var Ctor = COLUMN_TYPES[c.type], out = new Ctor(n), src = got ? got[c.extra] : null, big = Ctor === BigInt64Array || Ctor === BigUint64Array;
		for (var i = 0; i < n; i++) { var v = src[i]; out[i] = big ? BigInt(typeof v === "bigint" ? v : Math.trunc(Number(v) || 0)) : typeof v === "bigint" ? Number(v) : v; }
		return out;
	});
}

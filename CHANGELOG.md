# Changelog

## 0.26.1 (2026-12-08)

- `buildTiles` takes `extraColumns: [{ extra, name, type }]`: a typed extra-bytes field of the file is copied into an
  added column as the tiles are built (the field stays in the records too). A LAZ that carries labels as extra bytes
  (Kirra's KAP clouds carry their Fragments run that way) then builds with a column `setColumn` can edit, with no
  pass over the store afterwards. The copy is made from each node's raw records before it is packed, on the pool's
  workers or this thread.
- A read that asks only for added columns (`readTile`, `readTiles`, `select` with `fields: ["fragment"]`) decodes no
  record: a compressed tile is not even unpacked, and no decode pool is started for it. Reading a label column back
  (colouring a cloud by its rocks, picking a rock) costs what loading its tile files costs.

## 0.26.0 (2026-12-07)

Fix ghosting on a 203.5-million-point store took 99.8 s: the find (55 s), moving 22,428 points (27 s), then a second
find over the whole store that found nothing (18 s).
- `fixDoubleLayerStore`: a pass after the first reads only the work tiles that read a point the pass before it moved
  (their box, core and overlap, meets the moved points' box, node by node, where they were and where they went). The
  other tiles read what they read before, so they cannot find anything new. A ghost in one corner of a big store now
  costs its second look a few tiles, not the whole store.
- `selectDoubleLayerStore` takes `near`, a list of boxes (world coordinates): only the work tiles that read a point
  inside one of them run.
- `onPass` and `passes` give each pass's `tiles` (work tiles read) and `nodes` (store nodes rewritten);
  `snapToLayerStore` returns `nodes`.
- Store edits that rewrite nodes (`deletePoints`, `keepPoints`, `setColumn` on a standard field, `setPositions`,
  `transformPoints`) keep every pool worker busy: each takes the next tile as it ends one. They used to run in groups of
  twice the pool's size, each group waiting for its biggest tile. After a failure no new tile starts, and the error is
  thrown once the tiles under way have ended. The signal is checked before each tile.

## 0.25.0 (2026-12-07)

A Fragments run on a polygon of a 203.5-million-point store ran out of memory ("Array buffer allocation failed"):
the caller read every point inside the polygon into one array and ran the in-memory `findFragmentsParallel` on it,
which then copied each work tile for its worker (16 of them at once). The store runs now take the polygon themselves.
- `findFragmentsParallel` / `findFacetsParallel` on a store take `polygon` (world x, y): only the points inside it run,
  tile by tile, each worker reading its own tile (about 0.3 GB a worker), so a polygon has no point limit, as a
  whole-store run has none. Only the tiles meeting the polygon are read. `outside` labels every other point (default
  0), in `byTile` and in the written `column`; with `polygon`, `byTile` lists only the nodes meeting its box. The
  result's `points` is how many points the run covered.
- A work tile that fails says which: "fragments on work tile 12 of 40 (about 1,031,212 points read with its overlap):
  ...". An error the library did not raise itself, in a worker or here (a RangeError when memory runs out), carries
  its top stack frames, for example "Array buffer allocation failed (at facetOutline (outline.js) < facetFragments
  (findFragments.js) < ...)". Worker errors used to arrive as the bare message.

## 0.24.1 (2026-12-07)

- An OPFS call that does not answer for 60 s no longer says "the edit was stopped and the store left as it was":
  the same limit stops builds, which remove their unfinished store. The message now says the browser's file system
  is stuck or busy with other work (a big store being deleted at the same time can hold other OPFS calls).
- An OPFS tile write whose first step (truncating the file) fails closes its handle, so the file can be written again.
## 0.24.0 (2026-12-07)

`buildTiles` writes far fewer files. A 281.7-million-point LAZ built in Chrome in about 7 minutes, 82 % of it creating
20,933 small tile files in OPFS (about 10 ms a file, whatever its size; the same bytes in one file take 0.2 s).
- Store layout 2: each build chunk's tiles go into one pack file, `pack/<chunk key>.pack`, written straight through;
  each tile's manifest entry gains `pack`, `at` and `size`. Only the chunk roots and the levels above them (a few
  hundred) are files of their own. 10 M points in 1,181 tiles: 48 files, was 1,184.
- Edits (delete, keep, columns, moves, snapshots, undo / redo) write the tiles they change as files of their own, as
  before; the tile's entry then no longer names the pack. A pack is removed once no tile of the store or of a snapshot
  uses it (and swept when a store is opened).
- `cloneStore` copies a pack whole, one pack at a time.
- Stores built by 0.23 and earlier (layout 1) open, edit and undo as before and stay layout 1: the tile files an edit
  writes still carry tile version 1, so an older las-laz-js still reads them. A layout 2 store opened by 0.23 or earlier
  is refused as "built by a newer las-laz-js".
- Backends gain `getRange(name, at, length)` (a tile read from its pack reads only its bytes).
- `buildTiles` stopped after its last chunk was queued now stops (ABORTED) instead of finishing, and chunks still being
  written end before the partial store is removed, so an abort leaves nothing behind.
- `removeScratchFile` no longer rejects for a file still open in another tab or worker (`NoModificationAllowedError`):
  it leaves the file and returns `false` (`true` otherwise), as `sweepStaleScratchFiles` skips such files. Seen as an
  uncaught rejection while OPFS stalled.

## 0.23.1 (2026-12-07)

- A compressed `buildTiles` into OPFS now asks for 3 % over the raw records (was 15 %), so large files that fit are
  no longer refused. Uncompressed builds are unchanged.

## 0.23.0 (2026-12-01)

A LiDAR cloud's floor follows the run's `minPoints`, not 30 spacings. The 30-spacing floor was scored on
photogrammetry, where reconstruction smooths the seams between rocks; a scanner measures them.
- New option on every fragments run (`findFragments`, `findFragmentsParallel`, on a store too): `sensor: "lidar"` |
  `"photogrammetry"`, and `floorFactor` (default 1.5). For LiDAR the floor is
  `floorFactor x spacing x sqrt(4 minPoints / pi)` (1.5 x the equivalent diameter of the smallest rock the run keeps:
  0.275 at 0.023 spacing and minPoints 50) and the tier follows the floor (under 0.3 fine, 0.6 coarse, 1.0 oversize).
  No `sensor`, or `"photogrammetry"`: exactly as before. A bad `sensor` or `floorFactor` is refused by name.
- New exports `floorOf(spacing, { sensor, minPoints, floorFactor })` and `LIDAR_FLOOR_FACTOR`;
  `resolutionOf(spacing, { sensor, minPoints, floorFactor })` takes the same options. Results carry `sensor`.
- A LiDAR run's `UNRESOLVED` warning no longer advises photogrammetry settings.

## 0.22.0 (2026-11-04)

A fragments or facets run on a big OPFS store no longer freezes after its regions, and replaces a previous run in one
rewrite:
- New `store.writeColumn(name, type, values, { selection, fill, drop, signal, onProgress })`: an added column written
  and others dropped in ONE pass over the nodes (one generation of each node, one manifest), where `addColumn`,
  `setColumn` and `removeColumn` take three whole-store rewrites. Cut short, the store is as it was.
- `findFragmentsParallel` / `findFacetsParallel` on a store write their `column` through it (one rewrite, was two), with
  the write on the progress bar; new `dropColumns: [names]` removes the previous run's columns in that same edit.
- OPFS calls that never answer (seen in Chrome: a store edit froze, a group of tile file calls waiting for ever, no
  error) reject after 60 s with a `BAD_STORE` error naming the call and the file; the edit rolls back, the store's later
  calls on that opening fail at once, and the next opening sweeps the edit's files. A sync access handle that arrives
  after the limit is closed.

## 0.21.0 (2026-11-04)

- New `selectScreenLine(view, line, { tolerance, signal, onProgress, threads })` on a tile store, and
  `selectScreenLine(cols, view, line, { tolerance })` in memory: the points whose pixel is within `tolerance` pixels
  (default 4) of an open polyline drawn on the screen, at any depth, through any camera (as `selectScreen`). On a
  store only the tiles whose box comes within `tolerance` of the line on screen are read, so a knife line finds the
  rocks it crosses without reading the cloud.

## 0.20.5 (2026-11-04)

- `measureFragmentsOnStore`: `box` is widened by half a cell before it is taken to whole cells. A box made from
  Float64 world reads (the edit's own points) round points the run places by their Float32 local coordinates no
  longer throws "outside box" when a box edge sits on a changed point a hair from a cell edge. Cells the edit
  leaves alone add nothing to the areas, so no number moves.

## 0.20.4 (2026-11-04)

Hand edits on a fragments run on a tile store (OPFS), never reading the whole cloud:
- New `measureFragmentsOnStore(store, { column, measure, ids, changes, box, areas, from, onProgress, signal })`. The labels
  are the run's column as the run (or the last edit) left it; `changes` is the edit (`[{ selection, label }]`, store
  selections as `selectPolygon` gives them), applied in memory: measure first, then write the same changes with
  `setColumn`. Only the nodes meeting `box` (widened to whole cells of the run's grid) are read: the asked rocks' points
  are measured as the run measures, and the areas move by what the edit does to those cells, from the `areas` passed in.
  Without `box` and `areas` the whole store is read a node at a time and the areas counted afresh. Returns
  `{ fragments, gone, tooSmall, surfaceArea, unassignedArea }` as `measureFragments`, each rock with its `box`.
- `findFragmentsParallel` on a store returns `measure` (with the run's frame, `origin`, and its plan grid, world) and a
  plan `box` per rock (`[u0, u1, v0, v1]`, world, on `measure.areas.axes`), so an edit's box is the touched rocks' boxes
  and the edit shape's.
- With no edit, a watershed rock no seam trimmed is its run record to the digit and the areas do not move; after an edit
  the areas equal a whole count of the store with the edit written. `measureFragments` refuses a store run's measure and
  `measureFragmentsOnStore` an in-memory one, each naming the other.

## 0.20.3 (2026-11-04)

- `measureFragments` takes points up to half a cell outside the run's area grid into the edge cell, instead of refusing them
  as another cloud's. Positions kept in Float32 and shifted to another local origin and back (a reload in Kirra) leave the
  pile's edge a hair outside the grid. A point further out still throws "outside the run's grid".
- Demo: the viewer's camera is orthographic, so a polygon drawn from above selects the points it covers on screen at every
  height.

## 0.20.2 (2026-11-04)

Hand edits on a fragments run, measured as the run measures:
- New `measureFragments(cols, label, { measure, ids, from, onProgress, signal })` and `FRAGMENT_REMOVED`. Measures a labelling of
  the run's points (0 fines, `FRAGMENT_REMOVED` or -1 out of the analysis, else a rock id, kept as given) as the run measured:
  a watershed rock by its PCA spans facing up, its outline on 2 cells; a facet rock facing out of the pile (the run's
  surfaceDistance and viewpoint; in a hybrid the pile of the points in no watershed rock, as the run took it), its outline on
  the run's outline cell; the run's areas (per pile cell for facets, else its plan grid), removed points in neither. Returns
  `{ fragments, gone, tooSmall, surfaceArea, unassignedArea }`; a rock under `minPoints` comes back `small: true`, its id in
  `tooSmall`, and counts as fines in the areas (one call an edit).
  Measuring a `findFragments` run's own labelling gives back its fragments and areas exactly (facets, watershed and hybrid;
  Float32 at a UTM origin); on `findFragmentsParallel` the areas and watershed rocks are exact and facet rocks close.
- Every `findFragments` and in-memory `findFragmentsParallel` result carries `measure`: plain data (method, minPoints, cell,
  outlineCell, surfaceDistance, viewpoint, the area grid) for `measureFragments`.
- The watershed's `unassignedArea` counts the cells of a label under `minPoints` as cells in no fragment, as the hybrid and
  the parallel run always did; before, it added those points' share of the surface. On the test piles the fines area moved by
  under 0.3 % at `minPoints` 400, under 0.01 % at the default 50. The hybrid's areas are now `cells x cell x cell`, as the others (a last-digit
  rounding change).
- Demo: Fragments has **Fragment to fines** and **Split fragment** on the fragment last hovered, measured with
  `measureFragments`; the other ids stay.

## 0.20.1 (2026-11-03)

- `parseControlPointPairs` skips lines starting `*` as comments, as it does `#`. Vulcan's Transparams3D pair files open with
  `*` lines (`* Full XYZ data, with station names`, the column names), and 0.20.0 refused them as bad rows.

## 0.20.0 (2026-11-03)

Control-point pairs for a local (mine) grid to a map grid:
- `fitTransform` models `"levelScale"` (2D Helmert: rotation about Z, one XY scale, XY shift, Z shift by the mean dZ; 2 or more
  pairs) and `"affine2d"` (6-parameter XY affine: X and Y scale, shear and rotation, XY shift, Z shift; 3 or more pairs not on one
  line). Both closed-form least squares in XY on centred Float64 offsets, `m[8] = 1` (Z never scaled or tilted), the same result
  shape as the other models; `scale` is `sqrt|det|` of the XY 2 x 2 and `rotateZ` its rotation (degrees). On a pure similarity
  `affine2d` equals `levelScale`; `level` on grid-scale-factor pairs shows the scale miss (3 mm per km at 0.999996865) that
  `levelScale` removes. `alignCloud` takes them too (ICP's increment is about Z only, as for `"level"`).
- New `parseControlPointPairs(text)`: both sides of each point on one line, as `name x y z E N RL` rows (tab, comma, semicolon or
  spaces; the name may end in `:` and hold spaces) or a Vulcan transformation error report. A report's `->` side is Vulcan's own
  transformed point, not the surveyed target: each block's targets are taken from its inverse block (`X_MINE2MGA` /
  `X_MGA2MINE`) by name, when every one sits at the printed residual from the computed point. `affine2d` on those targets
  reproduces Vulcan's printed residuals and RMS (checked on 24 of 32 real reports to 1e-6 m; the other 8, where
  Vulcan's Z is not a plain shift, differ by 0.3 to 14 mm). Returns `{ format, names, from, to, measured, blocks }`; each block keeps its title, names, from,
  computed, to, residuals, RMS and inverse.
- `applyTransform(T, x, y, z, out?)` and `MIN_PAIRS` (the minimum pairs per model) are exported.
- Demo: Register has a "Pairs file" mode (a pairs file or a made-up example report, one block at a time, the fitted RMS beside
  Vulcan's) and the two new models.

## 0.19.10 (2026-11-01)

The slow per-point tools never go silent, and run on every core:
- `selectOutliers`, `selectSparse`, `pointNormals`, `estimateNoise`, `denoisePoints`, `suggestDoubleLayer` (and `doubleLayerStats`),
  `pointSpacing` and `alignCloud`: `onProgress` ticks from the first moment (the k-d tree or grid build included: the build was the
  longest silent stretch on a big cloud) to the end, never going back, and `signal` is looked at on each tick (ABORTED). The
  callbacks keep their shape: `selectOutliers`, `selectSparse`, `pointNormals` and `denoisePoints` count points (x iterations); the
  others report a bar of 1000. `selectSparse`, `estimateNoise`, `suggestDoubleLayer` and `pointSpacing` had no `onProgress` before.
  The longest silent stretch of any of them at 1.5 million points is 0.1 s.
- New `selectOutliersParallel`, `selectSparseParallel`, `pointNormalsParallel`, `denoisePointsParallel` and
  `suggestDoubleLayerParallel`: the serial tool on tiles of the cloud with a ring of its neighbours, on the worker pool, with
  `threads`, `tile`, `onProgress` (one bar of 1000) and `signal`. The same answers: `selectSparseParallel` and `pointNormalsParallel`
  exactly, `denoisePointsParallel` exactly with a `sigma`, `selectOutliersParallel` exactly where a point's k nearest are within `overlap`.
  1.5 million points on 16 workers: `selectOutliers` 2.4 s -> 0.6 s, `pointNormals` 4.9 s -> 0.7 s, `denoisePoints` (2 passes) 11.5 s -> 1.8 s.
- `store.addColumn(name, type, fill, opts)` and `store.removeColumn(name, opts)`: `signal` (between groups of tiles, the store as it
  was) and `onProgress({ phase: "edit", done, total })`, the tiles in groups of 16 at once instead of one by one.
- `writeLas` takes `onProgress(done, total)` (points, as the LAZ chunks are written) and `signal` (the pool is closed with it);
  `store.writeLas` takes `signal` and `onProgress({ phase: "write", done, total })` by tile.
- Worker: `addColumn` and `removeColumn` post progress and stop with the job.
- Internal: `src/index/planFast.js` (the tile planner `dedupeParallel` uses too), `src/index/density.js`, `src/index/tileJobs.js`.

## 0.19.9 (2026-11-01)

Faster, and never a frozen bar (Remove duplicates on 30 million points sat at 2% for 45 s):
- `dedupe` / `dedupeSelection`: `onProgress(done, total)` ticks through the sweep (and the map pass), and `signal` is looked at on
  each tick. The sweep is 2 to 4 times quicker on one thread: kept points sit in cells whose size is chosen from the cloud's
  density (about 3 points a cell; a box meets 4 cells in plan, 8 in 3D, where 9 and 27 were looked up), the same points kept
  (checked against the old sweep on 600 random clouds, ties at exactly the tolerance included). 5 million points in scanline
  order, 3D: 5.6 s -> 1.6 s; plan: 2.4 s -> 1.1 s. In random order about 2 times quicker.
- `dedupeParallel(cols, tolerance, { z, threads, tile, onProgress, signal })`: dedupe on the worker pool, the same kept points in
  the same order with every column. Tiles on the plan each hold a ring of their neighbours' points; before the answer is
  trusted, every tile's belief about each ring point near its core is checked against the tile that owns the point, and a tile
  that disagreed is swept again with the owners' answers frozen (a chain of points a tolerance apart across several seams takes
  several rounds; after six the cloud is swept on this thread). 10 million points, 3D: 3.8 s on one thread, 0.86 s on 16
  workers. With `threads: 1`, or under 400,000 points, the cloud is swept on this thread.
- `mergeStores` / `splitStore`: the bar no longer rewinds or ends at 67% with `compress: true` (the pack phase had no place on
  it). `onProgress` is one bar of 1000 (copy, build, and for a split the delete from the source), and the split's delete takes
  `threads` and `signal`.
- `dedupeStore` and `smoothStore`: their closing delete / position writes are on the same bar as the region pass (the delete had
  been silent). `roughnessStore`, `findFragmentsParallel` and `findFacetsParallel` with a `column`: the column write takes
  `threads`, `signal` and progress, on one bar of 1000.
- `findFragmentsParallel` on one tile (small cloud or `threads: 1`) now passes `onProgress` to `findFragments`.
- Worker: `deletePoints`, `keepPoints` and `setColumn` post progress and stop with the job.
- New internal `src/progressBar.js` (one shared 0..1000 bar), used by these and `fixDoubleLayerStore`.

## 0.19.8 (2026-11-01)

Fixed (Fix ghosting on a large tiled cloud looked hung):
- `fixDoubleLayerStore`: `onProgress(done, total)` is now one climbing bar over the whole fix (`total` is 1000, and it ends at
  1000). The measuring takes the first 5%; each pass then gets its find (65%) and its write (35%), the first pass 60% of what
  is left and each later pass 40% of the one before (the last one the rest), so a second pass that finds nothing does not
  rewind the bar. Before, every pass sent the find's 0 to 1 again and the write sent nothing.
- `snapToLayerStore` writes through `setPositions` with `threads`, `signal` and `onProgress(done, total)` (points moved), so
  the writes run on the store's worker pool like every other tiled edit, can be stopped, and report. A stop leaves the batches
  already written (up to 10 M points a batch), none of the one it was in. `fixDoubleLayerStore` passes its `threads` and
  `signal` down to the finds and the writes.
- `dedupeStore` (its delete) and `smoothStore` (its writes) pass `threads` and `signal` to the store edit too.
- Worker: `snapDoubleLayer` posts progress and takes the job's abort.

## 0.19.7 (2026-11-01)

Added (an edit you can take back with no copy of the store):
- `store.snapshot(label?)` keeps the store as it is: it writes no tile file, only the manifest, which now holds a copy of
  itself (`manifest.snapshots`). The node files an edit replaces are kept while a snapshot names them.
- `store.restoreSnapshot(id)` puts the store back as it was at the snapshot and uses the snapshot up: later edits (deletes,
  keeps, column and position edits, transforms, added columns) are taken back and their files removed. It takes about as long as
  writing the manifest (13 ms on a 1,173 tile store) where `cloneStore` has to copy every file (about 2 ms a file in OPFS).
- `store.discardSnapshot(id)` lets one go and removes the files kept for it; `store.snapshots()` lists them (`{ id, label, at, points }`).
- Selections: one made before a delete or keep that a restore takes back is refused afterwards (select again); one made before
  a move or a column edit stays valid.
- The kept files cost the disk of the tiles replaced since the snapshot, until it is restored or discarded. Opening a store keeps
  them. `cloneStore` copies the store as it is and leaves the snapshots behind. `manifest.snapshots` is part of the manifest object a
  caller may post to another thread; it holds one copy of the node table for each snapshot.

## 0.19.6 (2026-11-01)

Faster:
- `transformPoints` and `setPositions` on a compressed store: a pool worker decodes the tile, moves the points, packs it and
  measures its box, and no records come back to the calling thread. Only the X, Y, Z bytes of the moved records are written (the
  other fields are never decoded). 1.5 M points of 3 M moved, 149 tiles: 1.7 s -> 1.2 s on the pool, 8.0 s -> 5.6 s on one thread.
  The files are the same on the pool and on one thread, and a pool that fails hands the tile to the calling thread.
- `cloneStore`: 32 files in flight instead of 8, and each file closed without forcing it to disk (the manifest, written last, is
  still flushed; a copy cut short is still removed). In Chrome, 1,000 files of 90 KB in OPFS: 4.1-4.6 s -> 2.7-2.8 s.
  OPFS spends about 2.2 ms creating a file whatever its size (1 KB files cost the same as 90 KB ones), and creating files in
  several workers was no quicker than in one, so a copy of N files stays near N x 2 ms.

## 0.19.5 (2026-10-31)

Added:
- `store.transformPoints(sel, { m, t }, opts)`: move the selected points to `m * p + t` (world coordinates, after the
  store transform) in one atomic edit on the worker pool. Returns `{ moved }`. Selections stay valid.
- `setPositions(value, opts)` takes `{ signal, onProgress, threads }` and decodes and packs on the pool (about 5x faster
  on a compressed store; the tile files are the same as on one thread).

Faster:
- `keepPoints` and `deletePoints` no longer decode a tile they empty whole (a keep that keeps none of it, a delete that takes
  all of it); the tile is written empty. A crop that keeps a small part of a big cloud decodes only the tiles its edge cuts.
- `mergeStores`, `splitStore` and `alignStores` read the source tiles with `readTiles` (the source store's pool, a few
  tiles ahead), not one tile at a time. `threads: 1` keeps the old order.

Changed:
- `onProgress` of `setColumn`, `deletePoints`, `keepPoints` and `setPositions` reports `done: 0` first and then as each
  tile is written, not at the start of each group of tiles. `keepPoints`' total counts the tiles it rewrites or empties.

## 0.19.4 (2026-10-31)

- `select` and the `select*` wrappers report `onProgress({ phase: "select", done: 0, total })` as soon as the tiles are classified, before the pool starts or any tile is read, so a caller can tell a scan has begun.

## 0.19.3 (2026-10-31)

Faster (a Categorise on a big compressed tile store ran one tile at a time on one thread):
- `setColumn` on a standard field (classification, intensity, ...), `deletePoints` and `keepPoints`: on a compressed store
  the tiles are decoded and packed on the store's worker pool, several at a time (about 3x faster on 1.5 M points, 149 tiles).
  `threads: 1` in the options keeps it on the calling thread. The tile files are byte for byte the same either way. A pool
  that fails, or gives no answer for 30 s, hands that tile and the rest to the calling thread.
- `keepPoints` no longer reads a tile it keeps whole; `onProgress` counts only the tiles that are rewritten.
- The signal is checked between groups of tiles (twice the pool size) rather than between single tiles.

## 0.19.2 (2026-10-31)

Added (a big selection or column edit on a tile store gave nothing to show and nothing to cancel):
- `select`, `selectBox`, `selectPolygon`, `selectScreen` and `selectClasses` take `signal` and `onProgress` (and `threads`)
  in their options. `onProgress({ phase: "select", done, total })` counts the tiles to be read, which are known before
  the first is read; a signal stops the selection with ABORTED between tiles.
- `select` decodes the tiles it reads through the store's worker pool, as `readTiles` does (`threads: 1` keeps it on the
  calling thread). The selection is the same.
- `setColumn`, `deletePoints` and `keepPoints` take `{ signal, onProgress }` as a last argument.
  `onProgress({ phase: "edit", done, total })` counts the tiles rewritten. A signal stops the edit with ABORTED
  between tiles, and the store is as it was (the new tile files are removed, the manifest is not written).

## 0.19.1 (2026-10-31)

Fixed (a tile build that stalled for good at 98% in Chrome, with a 177 M point cloud on 16 workers):
- `buildTiles` with `compress`: the last step (packing the chunk roots and the levels above them) waits at most 30 s
  for the worker pool to answer one node, then packs that node and every later one on the calling thread. A pool that
  loses a reply, or fails, no longer holds the build; the store is byte for byte the one the pool makes.
- `buildTiles` reports that last step as its own `onProgress` phase, `"pack"` (after `"tiles"`, which now ends when the
  last chunk is done). It sent nothing before, so a healthy pack looked frozen.
- The worker pool: a worker's `messageerror` (a reply that cannot be read) fails the pool's waiting tasks, as an
  `error` does; and a task that cannot be sent (`postMessage` throws, for a buffer already transferred) fails alone and
  the worker goes back to idle. Both used to leave the task waiting for ever and, for a failed send, the worker lost.

## 0.19.0 (2026-10-30)

New (double layers: a surface matched twice leaves a second sheet above or below the real one):
- `selectDoubleLayer(cols, { cell, minGap, maxGap, keep, minPoints, smooth, anchor, minArea, coherence })`: points go into XY cells; in
  a cell the heights split into layers where they jump by more than `minGap`; a cell with two layers keeps one
  (`keep`: `"auto"` the one with most points, `"upper"`, `"lower"`) and the other is the ghost. Returns the ghost
  points as a selection, `dz` (what to add to each one's z to land on the kept layer; the cell's offset, averaged
  over `smooth` rings of cells so a drifting sheet is followed), `dominantZ`, `partner` (the kept layer's points in
  those cells) and `stats`.
- `snapToLayer(cols, found, { mode, blend, inPlace })`: `"offset"` (add dz, keeps the ghost's relief), `"surface"`
  (flatten onto the kept layer) or `"average"` (the ghost and the kept layer meet part of the way; `blend`).
- `selectDoubleLayerStore(store, opts)` and `snapToLayerStore(store, found, opts)`: the same over a tile store, on
  the work tiles (every tile on one grid anchored at the store's corner, an overlap of `smooth + 2` cells).
- A ghost is a sheet over an area, not a rock: `minArea` (m², default 0 = off) keeps a double cell only when it joins
  its neighbours into a patch that large, and neighbours join only when their offsets agree within `coherence`
  (default `minGap / 4`). Isolated boulders and rubble at different heights are dropped; `stats.cellsDropped`
  counts the cells lost.
- `selectDoubleLayerStore` takes `box` (file coordinates): it searches only inside it and reads only the tiles it
  meets, with the same answer inside the box as a run over the whole store.
- `selectTiles` takes `view.clipBox` (any side may be left out): tiles wholly outside it are not picked, so a crop
  box spends the point budget on what it shows.
- Worker messages `findDoubleLayer`, `classifyDoubleLayer` and `snapDoubleLayer`; the demo has a Ghosting tab:
  a top-down overview of what is loaded (drawn once on a 2D canvas), a draggable crop box on it (draw, move,
  resize by edge or corner, or type the corners) that cuts the 3D view to a slab, side views of the box, and
  the double-layer controls, searching only inside the box. The box outline is drawn in the 3D view.
- Layers are vertical: this is for terrain, benches and floors, not a near-upright face. The cell must be small
  enough that the real surface's own slope across it is less than `minGap`.
- `bridge` (metres, default 0): double cells that far apart join into one patch before `minArea` is judged, for a
  sparse ghost whose sheet has holes (the offsets may differ by `coherence` for each cell of the distance). On the
  402 test window it took one pass to join 93% of a ghost that touching cells left in pieces under the patch size.
- `suggestDoubleLayer(cols, { strength })` works the options out from the points: cell from the density, gap from the
  roughness of the ordinary cells, patch and bridge from the cell. `doubleLayerStats` and `addDoubleLayerStats` are
  the measurement it is built on (a cloud read in pieces adds up). `strength`: `"gentle"`, `"normal"`, `"thorough"`, `"aggressive"`.
- `suggestDoubleLayerStore(store, { box, strength })` and `fixDoubleLayerStore(store, { box, strength, mode, keep,
  maxPasses, settings, dryRun, onPass })`: measure, find, snap and repeat until nothing is left, in one call. Worker
  messages `suggestDoubleLayer`, `fixDoubleLayer` and `doubleLayerPoints` (the found points, for a highlight).
- The demo's Ghosting tab is two buttons and a strength: Show ghosting marks what it finds in pink over the 3D view
  (an overlay, nothing in the store changes) and Fix ghosting moves it onto the main surface. The old controls
  (cell, gap, patch, steady, max gap, min points, bridge, keep, smooth, class, snap mode, blend) are under
  Advanced settings, with defaults that suit ODM clouds (cell 0.15, gap 0.06, 3 points, patch 1 m², bridge 0.45).
- A tile store's region job may return a summary with no per-point arrays (`doubleStatsRegion`): the Worker's
  transfer list no longer assumes `node` and `index`.

## 0.18.2 (2026-10-29)

- A 0 you pass is refused, not replaced by a default (`x || default`): `smoothStore` `batchPoints` of 0 would have run with the default 10,000,000; it now throws "batchPoints must be a whole number >= 1". The same for `openScratchReader`'s `windowSize` (the browser scratch-file path).

## 0.18.1 (2026-10-29)

- `dedupe` is about 2.5x faster when it thins a lot: it no longer finds the nearest kept point for every dropped point, a result only `dedupeSelection` returns. WALL.las (4.3M points, thinned to 0.1 m, 1.44M kept): 5.9 s to 2.4 s. The points kept are identical. `dedupeSelection(cols, tol, { map: false })` does the same for a caller that needs only `keep`; its `map` is then `null`.

## 0.18.0 (2026-10-28)

New (for Kirra's open items: polygon pruning, the 3D screen-shape selection, cloneStore, buildTiles threads):
- `store.selectScreen(view, polygon, { boundary, tolerance })` and `selectScreen(cols, view, polygon)`: the
  points inside a shape drawn on the screen, through any camera (perspective or orthographic; plan, section,
  oblique). The view is selectTiles' (`viewProjection`, `width`, `height`, `localOrigin`); the polygon is in
  pixels from the canvas's top-left, y down (a mouse event's offsetX / offsetY). Every point the shape covers
  at any depth, between the near and far planes.
- Pruning by tile box in `selectBox`, `selectPolygon` and `selectScreen` on a store: a tile wholly outside the
  shape is not read; one wholly inside is taken whole without being read; only tiles the edge crosses are
  opened. A lasso over a 400k-point store read 92 of 341 tiles (polygon) and 70 of 341 (screen), where before
  every tile under the polygon's bounding box was read (and every tile, for a screen shape). The verdict
  keeps a margin past the tolerance and float rounding, so the points are the same as reading every tile.
- `store.select(fn, { classify })`: your own box rule (-1 skip, 1 take whole, 0 read).
- `cloneStore(store, where, { replace, signal, onProgress })`: a copy of a store elsewhere (memory, OPFS, a
  folder), its files as they are (nothing decoded), the manifest last; run in the store's edit queue, refused
  if the store changed in another tab during the copy; a cut-short copy leaves nothing.
Faster (buildTiles):
- The distribute pass groups each window's records by chunk on the worker pool (op "bucket",
  src/tiles/locate.js); the build's thread only appends.
- The reader decodes several windows ahead (two chunks a worker, at most 8 windows), not one: a LAZ pass
  went from 2.7 to 2.0 s on 22 M points (16 workers).
- The levels above the chunk roots are compressed on the pool.
- Measured, 22 M-point LAZ (376 MB), compressed store: Node to a folder 14.6 s → 10.9 s; Chrome to OPFS
  25.9 s → 21.0 s (distribute 9.0 → 4.8 s). What is left in Chrome is OPFS opening one file a tile: about
  2 ms each (4 with the flush), serialised by the browser whatever thread asks (16 workers writing at once
  were no faster), about 8 s of this build. To memory the same build takes 11.7 s.
Tests: the store selections against the per-point rule on every tile (concave lasso, tolerance, "inside",
Z limits, a rotated store; perspective, the camera inside the cloud, slanted orthographic), fewer tiles
read; selectScreen against a projection written in the test; a top-down orthographic rectangle equals the
box below it; rectAgainstPolygon against sampled points; cloneStore (raw and compressed, a folder opened
again, edits stay apart, refusals, abort); buildTiles from a LAZ on 1 and 4 threads byte for byte.

## 0.17.0 (2026-10-27)

New (for Kirra's Stray points, Sparse points and Roughness on stored clouds):
- `selectOutliersStore(store, { k, multiplier })`: selectOutliers' rule (PDAL statistical) over a whole
  tile store. Each work tile measures its core points' mean distance to their k nearest with an overlap
  for their neighbours (default 30 point spacings, at least 0.5 m); the cloud's mean and spread are the
  tiles' Welford sums combined (Chan), then one threshold. Returns the store's selection, and the mean,
  sd and threshold.
- `selectSparseStore(store, { radius, minNeighbours, xy })`: selectSparse, exact with an overlap of one
  radius.
- `roughnessStore(store, { maxDistance, k, column })`: each point's plane residual (pointNormals) per
  node (`byTile`), and with `column` written to the store as an added f32 column.
- `meanDistances(cols, k)` (internal, src/ops/outliers.js): selectOutliers' per-point means and sums.
Tests: a UTM-scale store with 300 strays and lone points on 9+ tiles: the same outliers as in memory
(within 2), the same sparse points, the same roughness values (RED with no overlap).

## 0.16.7 (2026-10-27)

CI:
- The first CI run failed one test on both Node versions, "a cropped read peaks below a full read":
  on GitHub's Linux runners maxRSS never rose for either read (the process's start-up peak was already
  higher), so it compared 0 with 0. Where a full read's peak does not rise, peak memory cannot be
  measured, and the test now skips saying so; it still runs where it can measure (locally: passes).
  Every other test passed on Node 22 and 24.

## 0.16.6 (2026-10-27)

CI:
- `.github/workflows/test.yml`: the test suite on every push to main and every pull request, on Node 22
  and 24, and the coverage gates (lines 97, branches 88, functions 97) on Node 22. Wall-clock limits
  skip under CI (shared runners vary), as they already did under coverage; the PDAL cross-checks and
  the private sample tests skip without PDAL and the samples. Locally as CI: 947 pass, coverage 99.70
  / 96.18 / 97.62. (From an outside review.)

## 0.16.5 (2026-10-27)

Tests:
- LAZ fuzzing (`test/laz/fuzz.test.js`): every LAZ fixture (formats 0-3, 6-8, with and without extra
  bytes) damaged 60 ways, deterministically: cut short in the header, the VLRs, the point data and the
  chunk table; bytes flipped in the point data; the chunk table's offset and entries scrambled. Each
  read, on this thread and on the pool, must end in a LasError (TRUNCATED, BAD_VLR, BAD_HEADER,
  UNSUPPORTED seen) or a read, never a raw TypeError / RangeError, within 10 s. All 540 pass; no code
  change was needed. (From an outside review.)

## 0.16.4 (2026-10-27)

New:
- Browser storage running out is a clear `LasError` with the new code `NO_SPACE`, not a raw
  `QuotaExceededError`: `buildTiles` into OPFS checks `navigator.storage.estimate()` first and refuses
  up front when the build will not fit (about 1.15 x the raw records, held once by the distribute pass),
  naming the space needed and free; a write that still hits the quota (tile store or scratch file) is
  NO_SPACE naming what was being written, and a failed build removes its partial store, as before.
  (From an outside review.)

## 0.16.3 (2026-10-27)

Changed:
- `chooseScaleOffset` (the writer's default scale and offset, and the tile store's): the offset is the
  bounds' centre snapped to a multiple of 100,000 x the scale (100 m at millimetres), as PDAL and
  LAStools keep offsets round, so stored integers stay readable and files of one site share an offset.
  Every point stays well inside an int32 (the snap moves at most 50,000 counts). The scale is
  unchanged. (From an outside review.)

## 0.16.2 (2026-10-27)

Fixed:
- Point formats 6-10 now always set the global-encoding WKT bit (LAS 1.4 R15: their CRS can only be
  WKT), with or without a CRS; before, only with a WKT CRS, and PDAL warned "Global encoding WKT flag
  not set for point format 6 - 10" on our files. Formats 0-5 set it only with a WKT CRS, as before.
  (From an outside review.)

## 0.16.1 (2026-10-27)

Fixed:
- mergeStores / splitStore on OPFS left their scratch LAS behind: its sync handle was still open, so
  the removal was refused (and the error swallowed). The writer now closes before the file is read
  or removed. Checked in Chrome: none left.

## 0.16.0 (2026-10-27)

Whole-cloud edits on a tile store (no point limit: never the cloud in memory):
- `alignStores(moving, fixed, opts)`: alignCloud on the stores' thinned top octree levels (moving 1 M,
  fixed 4 M points by default), local to each store's centre; `apply` composes the transform onto the
  moving store. Either side may be columns. `storeSample(store, maxPoints)`.
- `dedupeStore(store, tolerance, opts)`: dedupe's rule over the whole store on the work tiles; one
  delete (`apply: false` to only find them). The same count as dedupe in memory.
- `smoothStore(store, opts)`: denoisePoints over the whole store, each tile with an overlap, one sigma;
  the moved points wait in scratch until every tile is read (an edit replaces node files, so none runs
  while workers read), then setPositions writes them in batches (`batchPoints`, 10 M). Within 0.5 mm
  of denoisePoints in memory, seams included; a stop before the writes leaves the store untouched.
- `mergeStores(stores, { where })` and `splitStore(store, sel, { where, keep })`: new stores streamed
  node by node in world coordinates (transforms applied) through a scratch LAS and buildTiles; the
  format holds every source's fields, the finest scale; split deletes the selection from the source.
- `store.setPositions({ key: { index, x, y, z } })`: move points in world coordinates (through the
  store transform's inverse); node boxes measured again.
- Already there, for crop, delete and move: `selectPolygon` / `keepPoints`, `deletePoints`, `transform`.

## 0.15.1 (2026-10-27)

Faster (found from Kirra's 160 M / 177 M imports):
- **OPFS tile stores** look each folder up once, not on every file: a walk from the OPFS root was
  about 7 ms of the 12 ms a tile write took. Every read and write of an OPFS store gains.
- **buildTiles** writes a chunk's node files 8 at a time and keeps the pool fed while earlier
  chunks' files are being written (it waited on each chunk's writes before handing out the next).
  The 59.7 M-point pile into OPFS in Chrome: 50 s, the tiles phase about 2.4 x faster (35 s, from
  about 83 s on a quiet machine); in Node (a folder) 26.4 s to 22.8 s.

## 0.15.0 (2026-10-27)

New:
- **Runs on a tile store, never reading the cloud whole.** `findFragmentsParallel(store, opts)` and
  `findFacetsParallel(store, opts)` take an open `TileStore`: work tiles are cut from the store's box,
  each worker opens the store and reads its tile and the overlap at full density (one node at a time,
  no pool inside a worker), and this thread keeps one label a point per node (about 6.5 bytes a
  point). Labels come back as `byTile` ({ key: Uint32Array }), and `column` writes them to the store
  in one edit at the end (an added u32 column; set again on a re-run; a name a field already holds is
  refused). The spacing is the median of 9 full-density samples; positions are about the store box's
  centre (`localOrigin` to choose), so a UTM-scale store has no Float32 jitter. Facets pieces of one
  face in neighbouring tiles are joined where they meet in a seam cell along the shared core edge;
  a joined facet carries `outlineParts`. `threads` defaults to 8 here (each worker about 0.3 GB),
  `tilePoints` 500,000. A store in memory runs its tiles on this thread. On the 59.7 M-point pile
  (4,244 nodes): hybrid in 119 s on 8 threads (86 s on 16), 386 MB on this thread; 59,681 fragments
  (60,827 in memory), unresolved 23.5 % (24 %).
- `resolutionOf(spacing)` and `FLOOR_SPACINGS` (30) are exported, so an app can say what a scan
  resolves (and its floor, 30 x `pointSpacing`) before a run.

## 0.14.2 (2026-10-27)

Fixed (found from Kirra's Facets dialog):
- `findFacetsParallel` and `findFragmentsParallel` given precomputed `normals` no longer drop to one
  thread: each tile gets its cut of them. On the ultra corner a facets re-run with them takes 13 s
  (a fresh run 17.7 s; before, one thread, about 100 s).
- `findFragments` method `"hybrid"` given `normals` threw ("normals must be … for this cloud"): the
  facet pass on the rest now takes the rest's cut.

New:
- `keepNormals: true` (`findFacetsParallel`): the result's `normals`, joined from the tiles', to pass
  back for a quicker re-run.
- `signal` (an AbortSignal) on both parallel runs: the workers end and the run rejects with ABORTED.
- Progress within the tiles: `onProgress(done, total)` in points (the tiles weighed by their points),
  from inside each worker, not only as tiles finish.
- `sliceNormals(normals, indices)` (internal, src/ops/normals.js).

## 0.14.1 (2026-10-27)

Behaviour changes (`sizeDistribution`):
- `lower` defaults to **0 (none)**, not the cloud's floor. The floor stays on the result as where
  sizes stop being measured rock by rock; it never cuts the curve. Set the site's fines size
  (`lower: 0.115`, say).
- The surface in no fragment (gaps, the toe, flat ground) is **not fines** by default: new
  `unresolved` (% of `surfaceArea`), and `finesShare` is now a share of the rock surface (sheets and
  fragments under `lower`). `grey: "fines"` keeps 0.12.0's count. On the whole 59.7 M-point pile at
  115 mm the old count read 30 % fines, 24 points of it the grey.
- Demo: Lower limit 0 = none (the floor shown beside it); the legend and the line under the curve
  give fines and unresolved apart, fines drawn tan and unresolved grey.

## 0.14.0 (2026-10-27)

Every core, on tiles. (No 0.13.0.)

New:
- `findFacetsParallel(cols, opts)`: `findFacets` on every core, on the same work tiles (overlap
  default max(0.5, 5 x maxDistance) m) with one planeDistance for all. A face wider than a tile is
  found in pieces; pieces sharing points in an overlap, within maxAngle, are joined into one facet
  and measured again. Ultra corner (10.9 M points, maxDistance 0.08): 104 s to 14 s, 20 facets and
  37 m² against 20 and 36 m². The demo's Facets tab runs it.
- `findFacets` returns `outlineCell`, the median of its facets' outline cells.
- `findFragmentsParallel(cols, opts)`: `findFragments` on every core. The cloud is cut into tiles on
  its two widest axes, each grown by an overlap wider than a rock (default max(2.5, reliefRadius +
  1.5) m), run in workers (browser or Node) with the whole cloud's spacing, and stitched: a fragment
  is kept from the tile whose core holds its centroid, and a copy across a seam is dropped. Options
  `threads`, `tile`, `overlap`. On the 10.9 M-point ultra corner the hybrid went from 64 s to 17 s
  (20 tiles, 16 threads), matching the same drawn rocks (38 / 60, 38 / 58).
- `findFragments` takes `spacing` when it is known (else it is measured).
- Demo: Fragments runs `findFragmentsParallel`, and on a read thinned by Max points it reads every
  point (inside the polygon) for the run and puts the labels back on the points shown.

Changed:
- `sizeDistribution` no longer warns `LOWER_UNDER_FLOOR` on a `fine` cloud: on a 1.5 cm scan a
  lower limit under the floor is the user's call.

Faster:
- Column-only tile edits (`addColumn`, `removeColumn`, `setColumn` of an added column) keep each
  tile's records as stored: on a compressed store they are copied packed, never decompressed and
  compressed again, and the tile's box is kept. On a 10.9 M-point, 848-tile LAZ store each step went
  from about 10 s to 0.3 s. A records edit (a standard field, a delete or keep) is unchanged.

## 0.12.0 (2026-10-27)

What a cloud can resolve, the watershed and the hybrid, limits and fines.

Behaviour changes:
- `sizeDistribution` weighs by **area** by default (was volume): on real piles volume let a few
  large fragments carry the curve.
- `findFragments`' `maxDistance` is optional: 4 point spacings by default.
- `sizeDistribution` given `findFragments`' whole result (not just its `fragments`) starts the
  curve at the fines: the surface in no fragment, sheets and fragments under the lower limit (by
  default the cloud's floor). An array without the new options and without sheets gives 0.11.0's
  curve.

New:
- `pointSpacing(cols)`: the spacing of a surface from each point's 32 nearest, orientation-free.
- Every `findFragments` result says what the cloud can resolve: `spacing`, `floor` (30 spacings,
  the smallest rock measured), `resolution` ("fine" ≤ 0.017 m, "coarse" ≤ 0.035, "oversize"
  ≤ 0.05, else "unresolved"), `warnings` (`COARSE`, `OVERSIZE_ONLY`, `UNRESOLVED`,
  `MAX_DISTANCE`, `SHEETS`, `FLOOR`, `SIDE_ON`, `IGNORED_OPTIONS`), `method`, and `sheet` on
  each fragment (c / b under 0.15: surface, not rock). A coarse cloud is warned of, never refused.
- `findFragments({ method: "watershed" })`: a muckpile seen from above, by a marker-controlled
  watershed on a height grid (relief above the local mean surface, seeds at the relief peaks,
  gaps clipped). `cell`, `reliefRadius` (about the largest rock), `seedHeight`, `clipBelow`.
- `findFragments({ method: "hybrid" })`: the watershed, then facet merging on what it left; the
  rock-shaped fragments found there are rocks too (`from` on each), the rest fines.
- `sizeDistribution`: `lower` and `upper` limits (everything over `upper` one share, the crusher
  gap say), `finesShare`, `over`, `p[P].below` / `.above`, `finesSize` to place the unseen fines,
  `warnings` (`LOWER_UNDER_FLOOR`).
- Demo: the method choice, the warnings line (a thinned read named too), a "What a cloud can
  resolve" table, lower / upper limit and fines size fields, colour by size range (bins between
  the limits, an "over" bin, fines grey), not a rock is fines, only the selection counted, vivid
  colours, a draggable side panel.
- `_dev/scoreFragments.mjs`: score a method against rock outlines drawn by hand (Kirra
  drawings.json or DXF).

## 0.11.0 (2026-10-26)

Fragments and size distribution.

- `findFragments(cols, { maxDistance })` splits a muckpile scan into fragments (rocks): facets on
  rock-face settings merged across convex edges, strongest first, while the fragment stays
  convex; steps and valleys keep rocks apart; edge-on faces join the rock they stay convex with;
  a one-hop fill; per fragment its PCA axes (2nd–98th percentile spans), `size` (b), area and
  outline; `surfaceArea` and `unassignedArea`. The pile's outward direction comes from a coarse
  grid, or from a `viewpoint`.
- `sizeDistribution(fragments)`: % passing by volume, area or count, an optional fines share,
  Swebrec or Rosin–Rammler fitted to the coarse part, P-values marked when extrapolated.
- Demo: a Fragments tab (floor warning, colours, outlines, hover, select fragment / oversize, the
  size curve, CSV, DXF) and the `fragment` extra-bytes field on save. Facets DXF polylines now
  carry their dummy point and 3D / closed flags (they sat inside a comment).

## 0.10.0 (2026-10-24)

Tiles and level of detail (Kirra #129).

- `buildTiles(las, { where })` splits a LAS / LAZ file into an additive octree of tiles (Potree
  style: each tile an even 128³-grid sample of its box, every point stored once) in memory, OPFS
  (`las-tiles/<id>`) or a Node folder. Two streamed passes, chunk octrees on the worker pool,
  memory bounded by `chunkPoints` (a grid cell over it, from a far outlier or a dense spot, is
  counted again finer); the same store byte for byte whatever `threads` is.
  A tile is the file's own records, optionally one LAZ chunk.
- `openTiles` reopens a store without rebuilding (A/B manifest, crash safe); `store.matches(file)`;
  `listTiles`, `removeTiles`.
- `selectTiles(storeOrManifest, view)`: the tiles a camera needs within a point budget, culled by
  the frustum, largest on screen first, for orthographic and perspective cameras.
- `store.readTile` / `readTiles` give point columns as `readPoints` does (local origin, Float32,
  the store transform, added columns).
- Edits in place: `select`, `selectBox`, `selectPolygon`, `selectClasses`,
  `combineTileSelections`, `deletePoints`, `keepPoints`, `setColumn`, `addColumn`,
  `removeColumn`, `transform`; `store.writeLas(sink)` writes the edited store to LAS / LAZ.
- The Worker gains the tile messages; `ERROR_CODES.BAD_STORE`.

## 0.9.3 (2026-10-24)

- `findFacets` `onProgress` climbs once to the total: growth revisits points on a rough wall, and
  each visit past the point count reported the total again (millions of calls on a 4 M-point scan;
  reported by Kirra). Progress now counts the points seen, each value is reported once, and the
  total only when the facets are done.

## 0.9.2 (2026-10-24)

Extra bytes: the LAS 1.4 Extra Bytes VLR, read and written, LAS and LAZ.

- `las.extraBytes` lists a file's extra fields (name, column, type, k, size, scale, offset, noData,
  min, max, description); `readPoints`, `chunks`, `readPointsToScratch` and the Worker read them
  by column, or all with `"extra"`. Types 1–10 come back in their stored type (64-bit as BigInt
  arrays), scaled fields as Float64 with no-data NaN, the deprecated array types with k values a
  point, undocumented bytes as one raw `extraBytes` column. A bad VLR never stops a read: the
  bytes come back raw and `las.extraBytesProblem` says why. Default fields are unchanged.
- `writeLas` / `createLasWriter` take `extraBytes`: fields of types 1–10 or raw, with scale,
  offset, no-data and description; the writer stores each field's raw min and max. A reader's
  `extraBytes` can be passed back, so a read → save keeps the records byte for byte. Values are
  checked before any byte of a batch is written. Without `extraBytes`, nothing changes.
- `parseExtraBytes(vlrs, header)` is exported.
- LAZ: the PDAL fixtures with extra bytes (f3x, f7x) now go through the writer, byte for byte.
- Demo: the File tab lists the extra bytes; reads keep them through edits, hover shows them, and
  both saves write them; **Save with facet / set** writes `facet` (u32) and `joint_set` (u16).

## 0.9.1 (2026-10-24)

Normals by range, for workers (trimesh-build-js 0.3.0).

- `pointNormals(cols, { k, maxDistance, start, end })` fits only points `start` … `end − 1`, their
  neighbours still searched in the whole cloud, so a range is that slice of a full run, bit for
  bit. `normal` / `residual` hold the range's points, the first at 0; `onProgress` counts them. A
  `start` or `end` that is not a whole number from 0 to the point count, or a `start` after
  `end`, is refused (`INVALID_ARGUMENT`). Without them, nothing changes.
- Demo: Facets DXF layers take the demo's set colours (the nearest distinct ACI), polylines BYLAYER.
- Extra bytes move to 0.9.2.

## 0.9.0 (2026-10-23)

Facets and joint sets (Kirra #127).

- `findFacets(cols, { maxDistance, maxAngle, planeDistance, minArea, minPoints, outlineCell, normals })`
  splits a cloud into flat facets by region growing on the 0.7.0 normals: per point its facet
  (0 none); per facet its pole, centroid, dip / dip direction (Kirra's convention), area (an
  in-plane grid), rms and outline (a closed 3D polygon on its plane). Ids by area. Each point is
  visited at most about three times, so rough rock does not regrow.
- `jointSets(facets, { maxAngle, minFacets, count, windows })` groups facets by orientation (axial,
  area-weighted): automatic (mean-shift), a count (spherical k-means) or your windows; per set the
  mean pole, Fisher K, the 95 % cone, facets and area; `pointFamily` gives each point its set.
- `poleOf`, `orientationOf`, `poleFromOrientation`: the orientation convention.
- Demo: a Facets tab (colours by facet or set, outlines, the sets table with Select, an equal-area
  stereonet, hover, facets / sets CSV and a Facets DXF of the outlines as 3D polylines, a layer per
  set); the side panel grows with the window (400-520 px, was 340 px) and the tabs wrap.

## 0.8.0 (2026-10-23)

Register: put a scan onto the mine grid or onto another cloud.

- `fitTransform(from, to, { model, weights })` fits a transform to point pairs, closed form:
  `"rigid"` (default), `"level"` (rotate about Z + shift) or `"scale"` (rigid + one scale). It
  returns `{ transform: { m, t }, residuals, dH, dZ, looResiduals, rms, worst, scale, rotateZ }`;
  `looResiduals` is each pair's residual under the fit made without it, so a bad control point
  that drags the fit still shows.
- `parseControlPoints(text, { columns })` reads name, x, y, z rows (tab, comma, semicolon or spaces;
  a tab file keeps spaces in names; E / N / RL style headers; BOM, CRLF, quotes, an optional blank
  last column; thousands separators refused, with or without a header); `matchControlPoints(scan,
  grid)` pairs them by name and lists the names on one side only.
- `alignCloud(moving, fixed, { pairs, model, movingOrigin, fixedOrigin, icp })`: the fit from
  picked pairs, then optional point-to-plane ICP on an even sample (normals fitted only where the
  sample lands, from each point's k nearest); `converged`, RMS before and after, the overlap, and
  `constrained`: directions the geometry barely pins (a floor's in-plane shift, a straight bench's
  shift along strike) stay at the picks instead of drifting.
- On real scans with a known answer and 2 cm picking noise: 75.8 mm → 4.6 mm (1 M points, 1.8 s)
  and 32.6 mm → 1.6 mm (34 M points, 9.9 s) largest error over the scan.
- Demo: a Register tab — align to a reference cloud by picked pairs (with ICP), or GCP from a control
  file and a target file or named picks; residuals with the left-out residual and the worst pair,
  preview, Apply (re-based to a new local origin), Undo, Copy transform. A far reference (a raw scan
  near 0,0 against one on the grid) is read about its own centre and drawn shifted over the scan.
- Demo: Save writes every point. It saved at most 5,000,000 points before: the Write tab thinned to a
  5 M page limit, and an unedited save re-read the file with the Read tab's Max points (5 M by default), so a
  55 M-point scan saved as under 5 M. Now an unedited save streams the whole file (every record that passes
  the class, return, bounds and crop filters; Max points only limits what is read for viewing) window by
  window through `createLasWriter`, and an edited save writes every edited point in batches. In Chrome and
  Edge the file goes straight to disk through the Save dialog, at any size; other browsers build it in memory
  and download it.

## 0.7.1 (2026-10-23)

Categorise: give selected points a LAS class, with names for your own classes.

- `classifyPoints(cols, selection, code, { overwrite, only, inPlace })` → `{ columns, changed }`.
  A point that already has a class keeps it by default: only points at 0 (created, never
  classified) or 1 (unclassified) change. `overwrite: true` changes every selected point; `only`
  lists the classes that may change. Copies by default (a new `classification` array, every other
  column shared, a `readPoints` result's `stats` dropped as stale); `inPlace` overwrites the input's
  array and keeps its `stats.classCounts` true. `overwrite` and `inPlace` must be booleans.
- `ASPRS_CLASSES`: the standard codes 0–22 (LAS 1.4 R15) and their names.
- Class names: `writeLas` and `createLasWriter` take `classNames: { code: name }` and write the
  Classification Lookup VLR (names of 1 to 15 printable ASCII characters); `openLas` reads it as
  `classNames` (`{}` when there is none or it is malformed; only names the writer would write back,
  printable ASCII and not all spaces); `parseClassLookup` is exported.
  The Worker's `open` result carries `classNames`.
- Colours: classes 19–22 have colours, and a code without one gets its own stable colour instead
  of grey, so user classes are told apart.
- Changed: a class above 31 in point formats 0–5 is refused (`INVALID_ARGUMENT`, naming the
  point). Those formats store 5 bits, and the writer used to drop the high bits silently (64
  became 0). The check runs before a batch touches the header totals, so a streaming writer that
  refuses a batch can still be closed with correct totals.
- Demo: a Categorise section on the Edit tab (Overwrite unticked by default, Add class, Undo
  classify), a class legend on the viewer, class names in Stats and in the saved file.

## 0.7.0 (2026-10-22)

Denoise: stray points, normals and smoothing, for fuzzy handheld scans.

- `selectOutliers(cols, { k = 8, multiplier = 2 })` selects stray points by PDAL's statistical
  outlier rule (a point's mean distance to its k nearest above the cloud's average plus
  `multiplier` standard deviations), for `removePoints`. Checked point for point against PDAL's
  `filters.outlier` `method=statistical`.
- `denoisePoints(cols, { method, k = 16, maxDistance, sigma, iterations = 1, normals, inPlace })`
  smooths the points against their neighbours (the other points among the k nearest within
  `maxDistance`, which is required): `"bilateral"` (default) moves each point along its normal
  and keeps crests sharp; `"mls"` moves it onto its neighbours' fitted plane. The noise level
  `sigma` is measured unless given. Returns columns as `transformPoints` does; `normals: true`
  adds a `normal` column.
- `pointNormals(cols, { k = 16, maxDistance })` → `{ normal, residual }`: unit normals (pointing
  up) and each point's RMS distance from its fitted plane; `estimateNoise` is the median residual
  over up to 100,000 points.
- `nearestPoints(index, point, k, { maxDistance, xy })` → `{ points, d }`: the k nearest on the
  0.6.0 voxel index, nearest first, ties to the lowest number.
- The denoise tools search an implicit k-d tree (about 4.6 bytes a point), which suits a scan's
  thousand-fold changes of density. On a 1 M-point handheld scan (Node): `selectOutliers` 2.5 s,
  `pointNormals` 4.6 s, `denoisePoints` 6.3 s, the measured noise going from 0.60 cm to 0.11 cm; on a
  34 M-point scan, `denoisePoints` takes about 3.7 min. A cluster of exact duplicates costs a search k
  points, not the cluster's size.
- Demo: a Denoise section on the Edit tab and a Roughness colour mode.

## 0.6.2 (2026-10-22)

- `dedupe` and `dedupeSelection` handle more than 16,777,216 occupied cells. They used a
  JavaScript Map, which stops at 2^24 entries, so a 20-30 M-point cloud at a small tolerance threw
  `RangeError: Map maximum size exceeded`. A typed-array hash table (5 bytes a slot) replaces
  it, with the same results and about 1.5 to 2 times the speed (2 M points: 0.9 s in 2D, 2.2 s in 3D).

## 0.6.1 (2026-10-22)

- Demo: a read bigger than the draw cap (20 M) is drawn as an even spread over the whole cloud,
  not its first 20 M points; selections and edits still act on every point read, and the
  selection line says how many selected points are on screen. `?drawCap=N` lowers the cap.

## 0.6.0 (2026-10-22)

Voxel neighbour index and the sparse-point (dust) filter.

- `selectSparse(cols, { radius, minNeighbours = 1, xy })` selects the points with fewer than
  `minNeighbours` other points within `radius` (inclusive), for `removePoints`. `minNeighbours: 1`
  keeps thin sparse features such as scanned blastholes. Checked point for point against PDAL's
  `filters.outlier` (`method=radius`; PDAL's `min_k` is `minNeighbours`, and PDAL does not count a
  point exactly `radius` away).
- `buildIndex(cols, { cellSize })`: a sorted voxel grid on flat typed arrays (6 to 8 bytes a point),
  over x / y / z or a k = 3 `positions` column, with exact queries: `nearestPoint` (3D, or `xy` in
  plan; `maxDistance`), `pointsInRadius` (a selection) and `pointsNearRay` (a cylinder or a cone,
  with each point's `t` along the ray and `d` from its axis, for a caller's snap). Rebuild it after
  any edit of the columns.
- `dedupeSelection(cols, tolerance, { z })` returns `dedupe`'s kept points as a selection and a
  `map` from every input point to the kept point it merged into (its nearest within the tolerance).
- Speed (Node): a 34-million-point LAS (Float32 after a local origin) indexes in about 1.1 s at
  about 8 bytes a point, and `selectSparse` at 2 m takes about 2.1 s.
- Demo: a Sparse points selection on the Edit tab.

## 0.5.0 (2026-10-22)

Point operations.

- Operations on point columns (the object `readPoints` returns, or any `{ count, <name>: TypedArray }`
  whose arrays are `count × k` long), with no dependencies. A selection is a `Uint32Array` of
  strictly ascending point indices, checked on use (`INVALID_ARGUMENT` names the bad position).
- Select: `selectBox`, `selectPolygon` (even-odd; `boundary: "touching"` keeps points on the edge,
  `"inside"` drops them; `tolerance`; `minZ` / `maxZ`), `selectClasses`, `selectReturns` (`returns`,
  `first`, `last`, `single`, any one matches), `thinSelection` (the reader's `maxPoints` rule,
  exported), and `unionSelections`, `intersectSelections`, `subtractSelections`.
- Apply: `keepPoints`, `removePoints`, `splitPoints`, `mergePoints`. Copies by default; `inPlace: true`
  on keep and remove compacts each column inside its own buffer and returns views of it (columns that
  share memory are refused). `mergePoints` takes the union of the columns, lists zero-filled ones
  in `filled`, widens types (Float64 over Float32 over integers; Int32 or Uint32 with Float32 gives
  Float64), and refuses a `k` mismatch, a column named `count` or `filled`, and signed with unsigned
  integers unless the signed type is strictly wider.
- Transform: `makeTransform({ shift, rotateZ, rotate, scale, about })` builds a row-major `{ m, t }`;
  `transformPoints(cols, T, { inPlace })` applies it in Float64 and returns a new `{ count, columns }`
  object (a copy has new x, y, z and shares the rest; `inPlace` returns the input's arrays, overwritten).
- `interleavePositions(cols, { layout, into, at, origin, float32 })` packs x y (z) into a caller's
  Float32 / Float64 buffer, shifting by `origin` in Float64 first.
- Reads: `index` field (each point's record number; Uint32, Float64 above 4,294,967,295 points);
  `polygon` / `boundary` / `tolerance` crop while reading, so only the region is decoded and held;
  `transform` applies in the fixed order record → world → T → minus `localOrigin` → Float32.
  Filters apply in file coordinates; the result's bounds and `dedupe` are in output coordinates,
  and the worker's elevation colour range follows the transform.
- Changed: an omitted (or `null`) `bounds` limit is now open. Before, a missing limit kept nothing.
  `polygon: null` means no polygon. `selectBox` and the `minZ` / `maxZ` of `selectPolygon` read a
  `null` bound as open too.
- `dedupe` moves every column (k values per point, such as an interleaved `positions` or `rgb`) with
  the kept points; other properties pass through. `transformPoints` with `inPlace` refuses x, y or z
  that share memory. `mergePoints` ignores a zero-point input when widening types.
- Demo: an Edit tab (polygon, box and class selections; keep, delete, split, transform, crop on
  read) and LAZ export.
- Docs: README "Point operations".

## 0.4.0 (2026-10-22)

Writes LAZ.

- `writeLas(points, { compress: true })` and `createLasWriter(sink, { compress: true })` write LAZ:
  point formats 0–3 (point-wise) and 6–8 (layered), with a LASzip VLR, 50,000-point chunks and a
  chunk table, as PDAL (LAZperf) lays it out. Plain JavaScript, translated from laz-rs
  (Apache-2.0), like the decoders. Formats 4, 5, 9, 10 cannot be compressed (`UNSUPPORTED`).
- `chunkSize`: points per chunk, a whole number 1 to 4294967294 (default 50,000); ignored without
  `compress`.
- `threads`: chunks compress on the worker pool the LAZ reader uses, written in chunk order, so the
  bytes are the same for any thread count. Automatic by default: from 4 chunks up, with at most 4
  workers, as gains flatten after about 4 (explicit `threads` are honoured); `1` is the calling
  thread. A 10 M-point LAZ (format 3) rewritten: `writeLas` 7166 ms on one thread, 1708 ms
  automatic (4 workers, 4.2×), 1624 ms with 16; `createLasWriter` 7109 ms, 2033–2246 ms, 1657 ms.
- With workers, up to about 2 tasks of 4 chunks per worker of records are in flight: about 55 MB
  at the automatic 4 workers with 50,000-point format 3 chunks. That holds across awaited
  `writePoints` calls; unawaited calls, or one huge batch, submit at once. An abandoned writer
  keeps its workers until `close()`.
- A streaming LAZ writer stops at its first error (a chunk, a sink write, `close()`):
  `writePoints` and `close` keep rejecting. Start a new writer. After `close()`, both reject
  (`ABORTED`).
- The compressed bytes are PDAL's (LAZperf's) with one lossless exception: in formats 6–8 a GPS
  time of −0 following +0 is coded as a change (LAZperf finds the doubles equal).
- Extra bytes are not written yet (as for LAS); they arrive with 0.7.0.
- Checked against PDAL 2.10: the committed fixtures' chunks, chunk tables and LASzip VLRs are
  PDAL's bytes; PDAL reads what we write (`pdal info`, `pdal translate`) and finds the same points
  field by field. Real files compress and read back to the same points: a 1.1 GB, 34-million-point
  LAS streams to a 155 MB LAZ (0.14 of its size) in 6.4 s; a 10-million-point LAZ recompresses to
  the same size in 2.7 s. That file, written by PDAL 1.6 in 2019, comes back as LAS 1.2 format 3 with
  the original's point data byte for byte, and opens in CloudCompare as LAS 1.2 format 3 and as
  LAS 1.4 format 7.
- Docs: README "Writing LAZ"; the demo says LAZ is read and written.

## 0.3.1 (2026-10-21)

Worker fixes.

- Node: a script that stopped part way through a parallel LAZ read (one `chunks()` window, then
  done) never exited, because an idle pool kept Node running. Workers now hold Node only while
  they have work.
- Node: `node --input-type=module -e` scripts can decode in parallel. Workers used to inherit
  `--input-type` and fail to start.
- A worker that cannot start (blocked or failing script) now means one-thread decoding, as
  documented, rather than a failed read. The pool waits for every worker to report ready.

## 0.3.0 (2026-10-21)

Faster LAZ.

- LAZ chunks decode in parallel on a pool of workers (browser Workers, Node worker_threads; one
  fewer than the cores, at most 16), with the next window decoding while the current one becomes
  columns. A 10-million-point LAZ reads in about 0.6 s (3.9 s on one thread); a 1.2 GB,
  160-million-point LAZ in about 12 s (102 s in 0.2.0). Output is identical.
- `openLas(src, { threads })`: automatic by default (used from 4 chunks up); `threads: 1` decodes
  on the calling thread. Falls back to one thread when workers cannot start.
- The decoder's hot loop does less: about 30% faster on one thread, same results.
- Demo: decodes in the background with a progress bar, then shows the cloud once; colour, ramp
  and range recolour the points already read instead of reading the file again.

## 0.2.0 (2026-10-21)

Reads LAZ.

- LAZ (LASzip) point formats 0–3 and 6–8 (item versions 2 and 3; version 4 unchecked), with extra bytes, are read by `openLas` /
  `readPoints` / `chunks` / `readPointsToScratch` and the worker exactly as LAS is: each chunk
  is decompressed into plain LAS records, then decoded by the same code, so every option works
  the same. Plain JavaScript, translated from laz-rs (Apache-2.0); the package licence is now
  `MIT AND Apache-2.0` (see `NOTICE`).
- Checked against an independent encoder: fixtures compressed by PDAL decode to exactly PDAL's own
  decompression, and real files to exactly their LAS twins (1 M points), or to PDAL's decompression
  (10 M points).
- `reader.laz` describes the compression. Wave-packet LAZ items, LASzip item version 1 and files
  without a chunk table are `UNSUPPORTED`; a LAZ cut short is `TRUNCATED`. `COMPRESSED_LAZ` is
  no longer thrown.
- Breaking: `strideFor` (deprecated in 0.1.1) is removed.
- Demo: reads LAZ, and shows its compression.

## 0.1.1 (2026-10-21)

Fixes from the 0.1.0 review. No breaking changes.

- `maxPoints` keeps exactly that many of the points that pass the filters, spread over the whole
  file. It used to keep only the start of a file, and with filters set could return nothing.
- Streamed chunks are coloured by one rule for the whole file, so windows no longer show seams
  (new `createChunkColourizer`; `colourize` gains `eightBit`).
- Opening a LAS 1.4 file no longer reads its EVLRs to the end of the file: a big EVLR has
  `bytes: null` until `readEvlrBytes(i)`. VLRs and EVLRs report `length`.
- Browser bundlers (esbuild, webpack, Vite) can bundle the package; the lazy Node import no
  longer stops them.
- `readPoints` and `writeLas` peak near the size of what they return (a 69 MB read peaked at
  233 MB, now 74 MB); Node files are read into one reused window buffer.
- `dedupe` is about 7 times faster.
- `createLasWriter` works with OPFS scratch writers and Node file handles, and with
  `writePoints` calls made without waiting.
- A custom `{ size, read }` source that returns a short read is `TRUNCATED`, never fewer points.
- Point formats 6–10 write their coordinate system as WKT, as LAS 1.4 requires; an EPSG code
  alone is refused for them.
- `strideFor` is deprecated (the reader no longer uses it) and goes in 0.2.0; `countKept` is new.
- Demo: bounds, dedupe, colour range, return and intensity histograms; safe on big files.

## 0.1.0 (2026-10-21)

First release: read and write ASPRS LAS.

- `openLas` reads the header, VLRs, EVLRs and coordinate system (GeoKeys / WKT) of LAS 1.0–1.4,
  from a File / Blob, ArrayBuffer, Uint8Array, Node path or any `{ size, read }` source.
- `readPoints` and `chunks` decode every point format (0–10) in windows of whole records, never
  holding the file whole; filters (classes, returns, bounds), even thinning (`maxPoints`),
  `dedupe`, `localOrigin` + `float32`, progress and abort.
- `readPointsToScratch` streams columns into OPFS scratch files.
- `colourize` by RGB (with 8-bit files detected), intensity, elevation or classification.
- `writeLas` and the streaming `createLasWriter` write LAS 1.0–1.4, formats 0–10, with EPSG or
  WKT coordinate systems.
- `las-laz-js/worker`: a module Worker with a documented message protocol.
- A Three.js demo.
- LAZ files open and report `compressed`; reading their points arrives in 0.2.0.

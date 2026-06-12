// Memory consolidation policy + the graph-ignore template (DEFINED here; Plan 4
// RUNS the consolidation op, Plan 5 ensures the ignore file at runtime).
//
// When a single scope's live `memory/` exceeds CONSOLIDATE_THRESHOLD_N notes, a
// `fleet-consolidate` op (Plan 4) merges/dedupes and ARCHIVES originals to
// `memory/_archive/` — never deletes (invariant 9). `_archive/` is excluded from
// recall traversal and from the graph (`.graphifyignore`).

// Configurable consolidation threshold (env override FLEET_CONSOLIDATE_N).
const CONSOLIDATE_THRESHOLD_N = Number(process.env.FLEET_CONSOLIDATE_N) || 40;

// The archive subdir name under a scope's `memory/`. Originals move here on
// consolidation; recall + the graph skip it.
const ARCHIVE_DIRNAME = '_archive';

// The committed `vault/.graphifyignore` lines, verbatim (spec §4 / §Module 5).
// graphify excludes scaffolding (digests, derived indexes, manifest, meta,
// artifacts, archives) so the graph reflects only authored notes.
const GRAPHIFYIGNORE_LINES = [
  'digest.md',
  'notes.md',
  '*.index.html',
  'index.html',
  'manifest.json',
  'meta.json',
  'artifacts/',
  '_archive/',
];

module.exports = { CONSOLIDATE_THRESHOLD_N, ARCHIVE_DIRNAME, GRAPHIFYIGNORE_LINES };

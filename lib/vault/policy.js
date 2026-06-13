// Memory consolidation policy + the graph-ignore template for the FLAT vault.
// When a scope's live memory/ exceeds CONSOLIDATE_THRESHOLD_N notes, a
// `fleet-consolidate` op (Plan 2) merges/dedupes and ARCHIVES originals to
// `_archive/` — never deletes (invariant 9). `_archive/` is excluded from recall
// and the graph.

const CONSOLIDATE_THRESHOLD_N = Number(process.env.FLEET_CONSOLIDATE_N) || 40;

const ARCHIVE_DIRNAME = '_archive';

// `vault/.graphifyignore` lines for the flat layout (spec v4 §3 Task 3 Step 4).
// graphify excludes derived/scaffolding (digests, derived indexes, web.json, meta,
// the per-session delta buffer, all artifact bytes, archives) so the graph reflects
// only authored notes. Plan 4 broadens the artifact line to sessions/*/artifacts/**.
const GRAPHIFYIGNORE_LINES = [
  'memory/**/_archive/',
  'features/*/digest.md',
  'memory/project/*/digest.md',
  'preferences/digest.md',
  'sessions/*/pending.md',
  'sessions/*/artifacts/**',
  'assets/rollups/**',
  '*.index.html',
  'index.html',
  'web.json',
  'meta.json',
  '_archive/',
];

module.exports = { CONSOLIDATE_THRESHOLD_N, ARCHIVE_DIRNAME, GRAPHIFYIGNORE_LINES };

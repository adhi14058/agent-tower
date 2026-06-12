// Canonical vault path primitives for the FLAT, scope-as-data vault (spec v4 §5).
// VAULT_ROOT is the one global vault; everything structural lives under it.
// Scope (project/feature) is stored in meta.json + web.json FIELDS, never encoded
// in the folder hierarchy — so there is no nested scopePath() any more. Flat path
// resolution lives in layout.js; this module owns the string primitives those
// resolvers and the id allocators build on.
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const VAULT_ROOT = process.env.FLEET_VAULT_DIR || path.join(os.homedir(), '.fleet', 'vault');

function vaultRoot() { return VAULT_ROOT; }

// Make a string safe as a single path segment (no slashes, no parent traversal,
// trimmed). Slashes become '-' (NOT stripped to empty) so distinct names stay
// distinct and migrated psegs match historically-produced ones. Falls back to
// 'unknown' for empties. (Existing semantics — preserved verbatim, spec §0.5.)
function sanitizeSeg(s) {
  return String(s == null ? '' : s).replace(/[/\\]/g, '-').replace(/\.{2,}/g, '.').trim() || 'unknown';
}

// The vault project segment (pseg) for a project path or name: basename, sanitized.
function projectSegment(projectPathOrName) {
  return sanitizeSeg(path.basename(projectPathOrName || '') || projectPathOrName);
}

// Deterministic, URL/link-stable slug from a display name (spec §0.4). Lowercase,
// strip accents/punctuation, collapse whitespace/underscores to single dashes.
// Empty → 'unfiled' (the always-present catch-all feature).
function slugify(name) {
  return String(name == null ? '' : name)
    .toLowerCase()
    .normalize('NFKD').replace(/[̀-ͯ]/g, '') // strip combining accents
    .replace(/[^\w\s-]/g, '')                          // drop punctuation
    .trim()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '') || 'unfiled';
}

// The project segment (pseg) for an absolute repo path, disambiguating collisions
// (spec §0.5): the first absolute path to claim a basename keeps the bare pseg; a
// later DIFFERENT path mapping to the same basename gets `<pseg>-<6hex sha1(path)>`.
// `taken` maps pseg -> absolute path of the claimant (from web.json.projects); pass
// {} when no registry is available (then it always returns the bare basename pseg).
function psegFor(absPath, taken = {}) {
  const base = projectSegment(absPath);
  const claimant = taken[base];
  if (!claimant || claimant === absPath) return base;
  // basename already claimed by a different path -> deterministic suffix
  const suffix = crypto.createHash('sha1').update(String(absPath)).digest('hex').slice(0, 6);
  return `${base}-${suffix}`;
}

module.exports = { VAULT_ROOT, vaultRoot, sanitizeSeg, projectSegment, slugify, psegFor };

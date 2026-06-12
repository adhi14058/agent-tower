// Canonical vault path resolution. VAULT_ROOT is the one global vault (keyed by
// absolute project path inside). Everything structural lives under VAULT_ROOT.
const os = require('os');
const path = require('path');

const VAULT_ROOT = process.env.FLEET_VAULT_DIR || path.join(os.homedir(), '.fleet', 'vault');

function vaultRoot() { return VAULT_ROOT; }

// Make a string safe as a single path segment (project/feature names): no slashes,
// no parent-dir traversal, trimmed. Falls back to 'unknown' for empties.
function sanitizeSeg(s) {
  return String(s == null ? '' : s).replace(/[/\\]/g, '-').replace(/\.{2,}/g, '.').trim() || 'unknown';
}

// The vault project segment for a project path or name (basename, sanitized).
function projectSegment(projectPathOrName) {
  return sanitizeSeg(path.basename(projectPathOrName || '') || projectPathOrName);
}

// scope: { project, feature?, session? } -> absolute folder under VAULT_ROOT.
// feature defaults to "Unfiled"; session segment is appended only when present.
function scopePath({ project, feature, session } = {}) {
  const parts = [VAULT_ROOT, 'projects', project, 'features', feature || 'Unfiled'];
  if (session) parts.push('sessions', session);
  return path.join(...parts);
}

module.exports = { VAULT_ROOT, vaultRoot, scopePath, sanitizeSeg, projectSegment };

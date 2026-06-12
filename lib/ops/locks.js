// Scope-path lock table for the ops orchestrator. Pure data structure (no fs, no
// async). Ops are locked ONE-PER-SCOPE (spec §Module 4): overlapping-scope ops
// queue (never run concurrently); acquisition order is by scope path to avoid
// deadlock. `'global'` is the sentinel scope whose lock is exclusive against
// everything (the spec's "single global graph lock"; Module 5 registers
// `rebuild-graph` with scope:'global').

// Serialize a scope descriptor to a stable path-like key.
//   { project, feature?, session? } -> "<project>/<feature>/<session>" (absent levels omitted)
//   a bare string ('global', 'preferences', an already-slashed key) passes through.
function scopeKey(scope) {
  if (scope == null) return '';
  if (typeof scope === 'string') return scope;
  const parts = [];
  if (scope.project != null) parts.push(scope.project);
  if (scope.feature != null) parts.push(scope.feature);
  if (scope.session != null) parts.push(scope.session);
  return parts.join('/');
}

// True iff one scope IS or CONTAINS the other. Segment-wise (NOT string prefix):
// `api/Auth` must NOT overlap `api/AuthV2` (a naive startsWith would wrongly say
// it does), while `api/Auth` correctly overlaps `api/Auth/S1`.
function scopesOverlap(a, b) {
  if (a === 'global' || b === 'global') return true; // global blocks everything
  if (a === b) return true;
  const sa = a.split('/'), sb = b.split('/');
  const n = Math.min(sa.length, sb.length);
  for (let i = 0; i < n; i++) if (sa[i] !== sb[i]) return false;
  return true; // one is a path-segment prefix of the other -> ancestor/descendant
}

// One-per-scope lock table. heldScopes: opId -> sorted scope keys it holds.
class LockTable {
  constructor() {
    this.heldScopes = new Map();
  }

  // True iff NO requested key overlaps ANY currently-held key.
  canAcquire(scopeKeys) {
    for (const want of scopeKeys) {
      for (const held of this.heldScopes.values()) {
        for (const h of held) {
          if (scopesOverlap(want, h)) return false;
        }
      }
    }
    return true;
  }

  // Record the op's keys SORTED (deadlock-free ordered acquisition by scope path).
  acquire(opId, scopeKeys) {
    const sorted = [...scopeKeys].sort();
    this.heldScopes.set(opId, sorted);
    return sorted;
  }

  release(opId) {
    this.heldScopes.delete(opId);
  }

  heldBy(opId) {
    return this.heldScopes.get(opId) || [];
  }
}

module.exports = { scopeKey, scopesOverlap, LockTable };

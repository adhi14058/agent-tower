// Cross-project "needs-you" inbox aggregation. Pure aggregator over the live
// sources; the thin Express handler injects them. Surfaces everything waiting on a
// human:
//   - sessions with status === 'needs-you'
//   - ops in state 'needs-you' or 'failed' (retryable — Module 4's retry())
//   - open (unresolved) conflicts
//   - proposed preferences awaiting approve/dismiss
// Each becomes { kind, id, title, project?, feature?, since, href, jumpTo, retryable? }.
// Sorted oldest-waiting first (the longest-blocked item floats to the top).

// kind -> a stable client route for the UI to navigate to. hrefs are advisory
// (the UI owns its router) but committed here so the contract is explicit.
function sessionHref(id) { return `/sessions/${id}`; }
function opHref(id) { return `/ops/${id}`; }
function conflictHref() { return '/memory#conflicts'; }
function preferenceHref() { return '/memory#proposed-preferences'; }

function buildInbox({ sessions = [], ops = {}, conflicts = [], proposed = [] } = {}) {
  const items = [];

  // Sessions that need you.
  for (const s of sessions) {
    if (s && s.status === 'needs-you') {
      const since = s.meta && s.meta.statusAt ? s.meta.statusAt : (s.createdAt || 0);
      items.push({
        kind: 'session',
        id: s.id,
        title: s.label || (s.meta && s.meta.name) || s.id,
        project: s.project || null,
        feature: s.feature || null,
        since,
        href: sessionHref(s.id),
        jumpTo: { kind: 'session', id: s.id, route: sessionHref(s.id) },
        retryable: false,
      });
    }
  }

  // Ops that need you or failed (both are retryable via Module 4's retry()).
  // ops is the orchestrator.list() shape { running, queue, recent }; needs-you/failed
  // live in `recent`. Be tolerant of a flat array too.
  const opList = Array.isArray(ops)
    ? ops
    : [...(ops.recent || []), ...(ops.running || []), ...(ops.queue || [])];
  for (const op of opList) {
    if (op && (op.state === 'needs-you' || op.state === 'failed')) {
      items.push({
        kind: 'op',
        id: op.id,
        title: `${op.name}${op.error ? ` — ${op.error}` : ''}`,
        opName: op.name,
        project: null,
        feature: null,
        since: op.endedAt || op.startedAt || op.createdAt || 0,
        href: opHref(op.id),
        jumpTo: { kind: 'op', id: op.id, route: opHref(op.id) },
        retryable: true,
        error: op.error || null,
      });
    }
  }

  // Open conflicts (unresolved ones float up; listConflicts already sorts pending
  // first, but include all and let `resolved` filter on the client if desired).
  for (const c of conflicts) {
    if (c && c.resolved) continue; // resolved conflicts aren't "needs-you"
    items.push({
      kind: 'conflict',
      id: c.id,
      title: `conflict: ${c.winnerTitle || c.winner} ⇄ ${c.loserTitle || c.loser}`,
      project: (c.scope && c.scope.project) || null,
      feature: (c.scope && c.scope.feature) || null,
      since: c.winnerCreated ? Date.parse(c.winnerCreated) || 0 : 0,
      href: conflictHref(),
      jumpTo: { kind: 'conflict', id: c.id, route: conflictHref() },
      retryable: false,
    });
  }

  // Proposed preferences awaiting approve/dismiss.
  for (const p of proposed) {
    if (!p) continue;
    items.push({
      kind: 'preference',
      id: p.id,
      title: p.text ? String(p.text).split('\n')[0].slice(0, 120) : p.id,
      project: null,
      feature: null,
      since: p.created ? Date.parse(p.created) || 0 : 0,
      href: preferenceHref(),
      jumpTo: { kind: 'preference', id: p.id, route: preferenceHref() },
      retryable: false,
    });
  }

  // Oldest-waiting first. Items with a 0/unknown `since` sort last (treated as newest).
  items.sort((a, b) => {
    const av = a.since || Infinity;
    const bv = b.since || Infinity;
    return av - bv;
  });

  return { items, count: items.length };
}

module.exports = { buildInbox };

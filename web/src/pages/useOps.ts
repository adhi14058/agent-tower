// The Ops page data hook. Loads the orchestrator's {running, queue, recent} view
// once (GET /api/ops), then live-merges every {type:'op', op} frame off the single
// multiplexed socket (useTowerSocket().onMessage('op', ...)). A live message that
// flips an op's `state` moves it between buckets WITHOUT a re-fetch — the buckets
// are derived from one id-keyed Map of the union of every op we've seen.
import { useEffect, useMemo, useState } from 'react';
import { useTowerSocket } from '../hooks/useTowerSocket';
import type { OpRecord, OpsList } from '../types';

// §7c — a human-readable "fired because…" line, DERIVED on the client from the
// fields already on the wire. The OpRecord.reason type field exists (P2) but the
// orchestrator runtime never populates it, and the orchestrator + the enqueue sites
// that would set it server-side are out of this plan's lane — so the Ops page (a UI
// concern per spec §7c, which says the reason "renders") derives it here, the single
// point that normalizes both the initial fetch and every live frame. If a server-side
// wire field is ever required, the boundary owner can populate it and this fallback
// drops out (we keep any reason the server already set).
//
// We discriminate on `triggeredBy` — the field that actually encodes the WHY (and the
// same field the manual/system badge reads) — so the reason and the badge can never
// contradict. `op.name` is consulted only for wording, and only where one trigger maps
// to one op. The threshold is NOT on the wire (only scope/key are, in `args`), so the
// consolidate phrasing names the threshold rather than a number that goes stale when
// TOWER_CONSOLIDATE_N is overridden. Wording follows the spec legend.
function reasonFor(op: OpRecord): string {
  if (op.reason) return op.reason; // honor a server-set reason if one ever arrives
  const args = (op.args || {}) as { scope?: string; key?: string };
  const scopeKey = args.key || args.scope || (op.scopeKeys && op.scopeKeys[0]) || 'scope';
  switch (op.triggeredBy) {
    case 'system:retention':
      return `scope \`${scopeKey}\` exceeded the live-note threshold`;
    case 'you:reconcile':
      return 'conflict resolved with the AI flag';
    case 'system:resolve':
      return 'feature/project conflict resolved';
    case 'system:merge':
      return 'merged into the target feature digest';
    case 'idle-defer':
      return 'vault was busy — rebuild-graph deferred';
    default:
      // No explicit trigger string: fall back to the op name's wording, else a
      // generic manual/system phrasing keyed off the same field as the badge.
      if (op.name === 'rebuild-graph') return 'vault idle ~60s with no working sessions';
      return triggerKind(op.triggeredBy) === 'manual' ? 'manual' : 'system trigger';
  }
}

// §7c — manual vs system, from `triggeredBy`. Manual = a person did it (the route
// default is 'you', and user-initiated triggers prefix 'you'); everything else
// ('system:*', 'idle-defer', etc.) is a system trigger.
export function triggerKind(triggeredBy: string | undefined): 'manual' | 'system' {
  return (triggeredBy || '').startsWith('you') ? 'manual' : 'system';
}

// Attach the derived `reason` to an OpRecord (idempotent — preserves a server reason).
function enrich(op: OpRecord): OpRecord {
  return { ...op, reason: reasonFor(op) };
}

// Bucket ops by their lifecycle state, matching orchestrator.list():
//   running -> running, queued -> queue, done|failed|needs-you -> recent.
// Sorts mirror the server: running newest-started first, queue by arrival
// (createdAt asc — FIFO), recent newest-ended first.
export function groupOps(ops: OpRecord[]): OpsList {
  const running = ops
    .filter((o) => o.state === 'running')
    .sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
  const queue = ops
    .filter((o) => o.state === 'queued')
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  const recent = ops
    .filter((o) => o.state === 'done' || o.state === 'failed' || o.state === 'needs-you')
    .sort((a, b) => (b.endedAt || 0) - (a.endedAt || 0));
  return { running, queue, recent };
}

export interface UseOps extends OpsList {
  all: OpRecord[];
  loading: boolean;
}

export function useOps(): UseOps {
  const { onMessage } = useTowerSocket();
  // One id-keyed Map is the source of truth; buckets are derived (useMemo) so a
  // state flip re-buckets the same record rather than duplicating it.
  const [ops, setOps] = useState<Map<string, OpRecord>>(() => new Map());
  const [loading, setLoading] = useState(true);

  // Initial load: seed the Map from the three buckets.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/ops');
        if (!res.ok) throw new Error(`${res.status}`);
        const list = (await res.json()) as OpsList;
        if (cancelled) return;
        const next = new Map<string, OpRecord>();
        for (const o of [...list.running, ...list.queue, ...list.recent]) next.set(o.id, enrich(o));
        setOps(next);
      } catch {
        /* leave empty; the socket may still deliver live ops */
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // Live merge: each {type:'op', op} frame upserts the record by id.
  useEffect(() => onMessage('op', (msg) => {
    const op = msg.op;
    if (!op || !op.id) return;
    setOps((prev) => {
      const next = new Map(prev);
      next.set(op.id, enrich(op));
      return next;
    });
  }), [onMessage]);

  const all = useMemo(() => [...ops.values()], [ops]);
  const grouped = useMemo(() => groupOps(all), [all]);

  return { ...grouped, all, loading };
}

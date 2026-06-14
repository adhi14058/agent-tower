// The Ops page data hook. Loads the orchestrator's {running, queue, recent} view
// once (GET /api/ops), then live-merges every {type:'op', op} frame off the single
// multiplexed socket (useTowerSocket().onMessage('op', ...)). A live message that
// flips an op's `state` moves it between buckets WITHOUT a re-fetch — the buckets
// are derived from one id-keyed Map of the union of every op we've seen.
import { useEffect, useMemo, useState } from 'react';
import { useTowerSocket } from '../hooks/useTowerSocket';
import type { OpRecord, OpsList } from '../types';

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
        for (const o of [...list.running, ...list.queue, ...list.recent]) next.set(o.id, o);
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
      next.set(op.id, op);
      return next;
    });
  }), [onMessage]);

  const all = useMemo(() => [...ops.values()], [ops]);
  const grouped = useMemo(() => groupOps(all), [all]);

  return { ...grouped, all, loading };
}

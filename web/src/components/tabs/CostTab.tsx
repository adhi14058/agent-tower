// The Cost tab (Plan 5). The session's token usage + computed cost from
// GET /api/sessions/:id/cost. available:false (no transcript / no usage / unknown
// model) degrades to a clear "cost unavailable — <reason>" panel, never a crash.
//
// Phosphor discipline: mono, numbers right-aligned, comment-style # labels in
// --text-3, no fills. Cost magnitudes come straight from the API (placeholder
// prices upstream — we render whatever is returned).
import { useCallback, useEffect, useState } from 'react';
import type { CostResponse, SessionSummary } from '../../types';
import { getCost } from '../../lib/insightsApi';
import Loading from '../states/Loading';
import ErrorState from '../states/Error';

const fmtInt = (n: number | undefined) =>
  typeof n === 'number' ? n.toLocaleString('en-US') : '—';

// USD with enough precision for sub-cent token costs.
function fmtUsd(n: number): string {
  if (!Number.isFinite(n)) return '—';
  return `$${n.toFixed(n < 1 ? 4 : 2)}`;
}

function UsageRow({ k, value }: { k: string; value: number | undefined }) {
  return (
    <div className="grid grid-cols-[1fr_auto] gap-2 px-3 py-1 text-xs">
      <span className="text-text-2">{k}</span>
      <span className="text-text-1 tabular-nums text-right">{fmtInt(value)}</span>
    </div>
  );
}

export default function CostTab({ session }: { session: SessionSummary }) {
  const [cost, setCost] = useState<CostResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const sessionId = session.id;

  const refetch = useCallback(async () => {
    setError(null);
    try {
      setCost(await getCost(sessionId));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [sessionId]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setCost(null);
    (async () => { if (!cancelled) await refetch(); })();
    return () => { cancelled = true; };
  }, [refetch]);

  if (loading) return <Loading label="# loading cost" />;
  if (error && !cost) {
    return <ErrorState label="# cost error" message={error} onRetry={() => { setLoading(true); refetch(); }} />;
  }

  if (!cost || cost.available === false) {
    const reason = cost && cost.available === false ? cost.reason : 'no cost data';
    return (
      <div
        data-testid="cost-unavailable"
        className="h-full w-full flex flex-col items-center justify-center gap-gap font-mono text-center px-6"
      >
        <div className="text-text-3 text-sm"># cost unavailable</div>
        <div className="text-text-2 text-xs max-w-sm leading-relaxed break-words">{reason}</div>
      </div>
    );
  }

  const { usage, model, price, costUsd } = cost;
  return (
    <div data-testid="cost-tab" className="h-full overflow-y-auto font-mono p-2 flex flex-col gap-2">
      <section className="border border-border-1 rounded-sm bg-bg-0">
        <div className="px-3 py-1.5 border-b border-border-1 text-[11px] text-text-3 flex items-baseline justify-between">
          <span># model</span>
          <span data-testid="cost-model" className="text-text-1">{model}</span>
        </div>

        <p className="px-3 pt-2 pb-0.5 text-[11px] text-text-3 select-none"># tokens</p>
        <div data-testid="cost-usage">
          <UsageRow k="input" value={usage.input} />
          <UsageRow k="output" value={usage.output} />
          <UsageRow k="cache read" value={usage.cacheRead} />
          <UsageRow k="cache write" value={usage.cacheWrite} />
        </div>
      </section>

      {price && (
        <section className="border border-border-1 rounded-sm bg-bg-0">
          <p className="px-3 py-1.5 border-b border-border-1 text-[11px] text-text-3 select-none"># price / 1M</p>
          <UsageRow k="input" value={price.input} />
          <UsageRow k="output" value={price.output} />
          {price.cacheRead != null && <UsageRow k="cache read" value={price.cacheRead} />}
          {price.cacheWrite != null && <UsageRow k="cache write" value={price.cacheWrite} />}
        </section>
      )}

      <section className="border border-border-2 rounded-sm bg-bg-1">
        <div className="px-3 py-2 flex items-baseline justify-between">
          <span className="text-text-3 text-[11px]"># total</span>
          <span data-testid="cost-total" className="text-accent text-base tabular-nums">{fmtUsd(costUsd)}</span>
        </div>
      </section>
    </div>
  );
}

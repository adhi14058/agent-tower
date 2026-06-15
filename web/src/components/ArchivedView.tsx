// The Archived view (v6 §9b). Lists features that were archived non-destructively into the
// flat `archived/<fid>/` vault area, each with an UN-ARCHIVE action (restores it to the
// active rail) and an OPEN action (open the feature + its still-attached sessions — they
// keep their `feature` field, so the board/terminals work read-as-usual).
//
// SELF-CONTAINED by contract: App swaps the pre-wired `case 'archived'` placeholder for a
// one-line <ArchivedView/>, so this component self-fetches its data (archived features via
// GET /api/features, which now includes archived ones flagged) and handles un-archive
// itself. The only prop is an OPTIONAL onOpenFeature (defaults to a no-op) so App can route
// "open" into its selection model when it wires this in.
//
// All feature text is rendered as escaped React text nodes (never innerHTML — spec §16).
import { useCallback, useEffect, useState } from 'react';
import type { Feature } from '../types';
import { getFeatures } from '../lib/api';
import { useDialog } from '../hooks/useDialog';

interface Props {
  /** Open an archived feature (it stays archived until un-archived). Default: no-op. */
  onOpenFeature?: (fid: string) => void;
}

type Load =
  | { kind: 'loading' }
  | { kind: 'ready'; features: Feature[] }
  | { kind: 'error'; message: string };

export default function ArchivedView({ onOpenFeature }: Props) {
  const dialog = useDialog();
  const [state, setState] = useState<Load>({ kind: 'loading' });
  const [busy, setBusy] = useState<string | null>(null); // fid currently un-archiving

  const load = useCallback(async () => {
    setState({ kind: 'loading' });
    try {
      const all = await getFeatures();
      const archived = all
        .filter((f) => f.archived)
        .sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0));
      setState({ kind: 'ready', features: archived });
    } catch (e) {
      setState({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const unarchive = useCallback(async (f: Feature) => {
    const ok = await dialog.confirm(
      `Restore “${f.name}” to the active rail?`,
      { title: 'Un-archive feature', okLabel: 'Un-archive' },
    );
    if (!ok) return;
    setBusy(f.id);
    try {
      const res = await fetch(`/api/features/${f.id}/unarchive`, { method: 'POST' });
      if (!res.ok) {
        const msg = await res.json().catch(() => ({}));
        await dialog.alert(`Un-archive failed: ${msg.error || res.statusText}`, { title: 'Un-archive feature' });
        return;
      }
      await load();
    } catch (e) {
      await dialog.alert(`Un-archive failed: ${e instanceof Error ? e.message : String(e)}`, { title: 'Un-archive feature' });
    } finally {
      setBusy(null);
    }
  }, [dialog, load]);

  return (
    <div className="h-full w-full overflow-auto bg-bg-0 font-mono" data-testid="archived-view">
      <div className="px-4 py-3 border-b border-border-1 flex items-center gap-2">
        <span className="text-text-1 text-sm">Archived features</span>
        <span className="text-text-3 text-[11px]">
          {state.kind === 'ready' ? `· ${state.features.length}` : ''}
        </span>
      </div>

      {state.kind === 'loading' && (
        <div className="p-4 text-text-3 text-xs">loading…</div>
      )}

      {state.kind === 'error' && (
        <div className="p-4 text-err text-xs" data-testid="archived-error">load failed: {state.message}</div>
      )}

      {state.kind === 'ready' && state.features.length === 0 && (
        <div className="h-[60%] grid place-items-center text-center px-6" data-testid="archived-empty">
          <div>
            <div className="text-text-2 text-sm"># nothing archived</div>
            <div className="mt-1 text-text-3 text-xs">
              Archive a feature from its avatar menu — it lands here and can be restored anytime.
            </div>
          </div>
        </div>
      )}

      {state.kind === 'ready' && state.features.length > 0 && (
        <ul className="p-3 flex flex-col gap-2 max-w-[840px]">
          {state.features.map((f) => (
            <li
              key={f.id}
              data-testid={`archived-feature-${f.id}`}
              className="rounded-sm border border-border-1 bg-bg-1 px-3 py-2.5 flex items-center gap-3"
            >
              <div className="flex-1 min-w-0">
                <div className="text-text-1 text-sm truncate" title={f.name}>{f.name}</div>
                <div className="text-text-3 text-[10px] mt-0.5">
                  {f.sessionIds.length} session{f.sessionIds.length === 1 ? '' : 's'}
                  {f.archivedAt ? ` · archived ${new Date(f.archivedAt).toLocaleDateString()}` : ''}
                </div>
              </div>
              <button
                type="button"
                data-testid={`archived-open-${f.id}`}
                onClick={() => onOpenFeature?.(f.id)}
                className="px-2.5 py-1 rounded-sm border border-border-2 text-text-2 text-[11px] hover:border-accent hover:text-text-1 transition-colors"
              >
                Open
              </button>
              <button
                type="button"
                data-testid={`archived-unarchive-${f.id}`}
                onClick={() => unarchive(f)}
                disabled={busy === f.id}
                className="px-2.5 py-1 rounded-sm border border-accent text-accent text-[11px] hover:bg-bg-2 transition-colors disabled:opacity-50"
              >
                {busy === f.id ? 'restoring…' : 'Un-archive'}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

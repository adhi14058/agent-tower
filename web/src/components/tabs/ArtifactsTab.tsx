// Per-session Artifacts tab (Plan 3 §6.2). Fills the TabbedPanel `artifacts` slot.
//
// Layout: a scrollable PILL ROW (one pill per artifact, from GET /api/artifacts?
// session=<id>) over the shared <ArtifactViewer> which renders the selected artifact
// INLINE by type (Plan 4 later swaps the inline render for the gallery drawer).
//
// Live: a {type:'artifact'} WS frame for THIS session re-fetches, auto-opens the
// announced slug, and flashes a transient "↳ auto-opened" indicator (~3s).
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Artifact, SessionSummary } from '../../types';
import { useTowerSocket } from '../../hooks/useTowerSocket';
import ArtifactViewer from '../ArtifactViewer';

type ListState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; artifacts: Artifact[] };

export default function ArtifactsTab({ session }: { session: SessionSummary }) {
  const { onMessage } = useTowerSocket();
  const sessionId = session.id;
  const idRef = useRef(sessionId);
  idRef.current = sessionId;

  const [state, setState] = useState<ListState>({ kind: 'loading' });
  const [selected, setSelected] = useState<string | null>(null);
  const [autoOpened, setAutoOpened] = useState<string | null>(null);
  const fadeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async (): Promise<Artifact[]> => {
    const res = await fetch(`/api/artifacts?session=${encodeURIComponent(idRef.current)}`);
    if (!res.ok) throw new Error(`${res.status}`);
    const data = (await res.json()) as { artifacts: Artifact[] };
    return data.artifacts ?? [];
  }, []);

  useEffect(() => {
    let cancelled = false;
    setState({ kind: 'loading' });
    setSelected(null);
    (async () => {
      try {
        const artifacts = await load();
        if (cancelled) return;
        setState({ kind: 'ready', artifacts });
        setSelected((cur) => cur ?? (artifacts[0]?.id ?? null));
      } catch (e) {
        if (!cancelled) setState({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
      }
    })();
    return () => { cancelled = true; };
  }, [load, sessionId]);

  // Live auto-open for THIS session. The transient "auto-opened" badge unmounts off the
  // CSS `animationend` (deterministic — fires when the fade completes), NOT a parallel
  // timer that can drift from the animation timeline. A repeated `artifact` frame for the
  // SAME id is a no-op for the badge (it never restarts the animation mid-fade); only a
  // genuinely new id re-shows it. A generous fallback timer covers the
  // prefers-reduced-motion case where `animationend` never fires.
  useEffect(() => {
    const off = onMessage('artifact', (msg) => {
      if (msg.sessionId !== idRef.current) return;
      (async () => {
        try {
          const artifacts = await load();
          setState({ kind: 'ready', artifacts });
          setSelected(msg.id);
          // Only (re)show + restart the fade when the announced id differs from the one
          // already flashing — a same-id re-broadcast must not reset the animation.
          setAutoOpened((cur) => (cur === msg.id ? cur : msg.id));
          if (fadeTimer.current) clearTimeout(fadeTimer.current);
          // Safety net only (reduced-motion → no animationend): well past the ~3s fade.
          fadeTimer.current = setTimeout(() => setAutoOpened(null), 8000);
        } catch { /* keep the prior list on a transient refetch failure */ }
      })();
    });
    return () => {
      off();
      if (fadeTimer.current) clearTimeout(fadeTimer.current);
    };
  }, [onMessage, load]);

  const retry = useCallback(() => {
    setState({ kind: 'loading' });
    load()
      .then((artifacts) => { setState({ kind: 'ready', artifacts }); setSelected((c) => c ?? (artifacts[0]?.id ?? null)); })
      .catch((e) => setState({ kind: 'error', message: e instanceof Error ? e.message : String(e) }));
  }, [load]);

  const artifacts = state.kind === 'ready' ? state.artifacts : [];
  const current = artifacts.find((a) => a.id === selected) ?? null;

  return (
    <div className="h-full flex flex-col bg-bg-1 min-w-0" data-testid="artifacts-tab">
      {/* header: comment-style label + auto-opened flash */}
      <div className="px-3 py-2 border-b border-border-1 flex items-baseline gap-2 shrink-0">
        <span className="font-mono text-text-3 text-[10px]"># artifacts</span>
        {autoOpened && (
          <span
            // key by id: a NEW announced id remounts the node → restarts the fade; a
            // same-id re-render reuses it (animation keeps running, never resets).
            key={autoOpened}
            data-testid="artifacts-autoopened"
            className="ml-auto font-mono text-[10px] text-accent border border-accent/50 rounded-sm px-1.5 py-0.5 animate-[fadeOut_3s_ease-in-out_forwards]"
            title={`auto-opened ${autoOpened}`}
            // Deterministic unmount: when the fade animation finishes, drop the badge —
            // the visual fade and the unmount are the same event, so they can't drift.
            onAnimationEnd={() => {
              if (fadeTimer.current) { clearTimeout(fadeTimer.current); fadeTimer.current = null; }
              setAutoOpened(null);
            }}
          >
            ↳ auto-opened
          </span>
        )}
      </div>

      {/* pill row */}
      <div className="px-2 py-1.5 border-b border-border-1 shrink-0 overflow-x-auto" data-testid="artifacts-pills">
        {state.kind === 'loading' && <span className="font-mono text-text-3 text-[11px]">loading…</span>}
        {state.kind === 'error' && (
          <span className="font-mono text-err text-[11px]">
            load failed: {state.message}
            <button type="button" onClick={retry} className="ml-2 px-2 py-0.5 rounded-pill border border-border-2 text-text-2 hover:border-accent hover:text-text-1 transition-colors">retry</button>
          </span>
        )}
        {state.kind === 'ready' && artifacts.length === 0 && (
          <span data-testid="artifacts-empty" className="font-mono text-text-3 text-[11px] italic"># no artifacts yet</span>
        )}
        {state.kind === 'ready' && artifacts.length > 0 && (
          <div className="flex items-center gap-1.5 whitespace-nowrap">
            {artifacts.map((a) => {
              const isSel = a.id === selected;
              return (
                <button
                  key={a.id}
                  type="button"
                  data-testid={`artifact-pill-${a.slug}`}
                  data-selected={isSel ? 'true' : 'false'}
                  data-borrowed={a.borrowed ? 'true' : 'false'}
                  onClick={() => setSelected(a.id)}
                  title={a.borrowed ? `${a.slug} — borrowed from ${a.createdByName ?? a.createdBy}` : a.slug}
                  className={
                    'px-2.5 py-1 rounded-pill border font-mono text-[11px] transition-colors shrink-0 '
                    + (isSel ? 'border-accent text-text-1 bg-accent-bg' : 'border-border-2 text-text-2 hover:border-accent hover:text-text-1')
                    + (a.borrowed ? ' border-dashed text-accent' : '')
                  }
                >
                  {a.title || a.slug}
                  {a.borrowed && <span className="ml-1 text-[10px] text-text-3" data-testid="pill-borrowed">↗ from {a.createdByName}</span>}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* viewer */}
      <div className="flex-1 min-h-0">
        {current ? (
          <ArtifactViewer artifact={current} controls={['expand', 'main', 'fullscreen']} />
        ) : (
          <div
            data-testid="artifacts-stage-empty"
            className="h-full grid place-items-center font-mono text-text-3 text-[11px]"
          >
            # select an artifact
          </div>
        )}
      </div>
    </div>
  );
}

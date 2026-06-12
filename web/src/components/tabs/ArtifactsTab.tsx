// The per-session Artifacts tab (Plan 3, Task 5). Fills the TabbedPanel `artifacts`
// slot via setTabComponent('artifacts', ArtifactsTab).
//
// It is the in-app receiver for the artifacts pipeline: it fetches THIS session's
// artifacts from the manifest (GET /api/artifacts?session=<id>), lists them in a
// file switcher, and shows the selected one in a 2px-bordered light <iframe> served
// from GET /api/artifacts/file (text/html). It does NOT embed the server-owned
// roll-up — it points at one individual artifact's own light editorial index.html.
//
// Live: a {type:'artifact'} WS frame for THIS session re-fetches the list, AUTO-OPENS
// the announced slug, and flashes a transient "auto-opened" indicator (~3s).
//
// Phosphor (Appendix A): mono everywhere, comment-style `# artifacts` label in
// --text-3, no filled buttons (1px border, accent on hover/selected), near-square
// radii. The iframe is the one light-on-dark window in the app — its 2px border is
// the only place a heavier frame is intentional (it contrasts the dark chrome).
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Artifact, SessionSummary } from '../../types';
import { useFleetSocket } from '../../hooks/useFleetSocket';

type ListState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; artifacts: Artifact[] };

// Build the iframe src for an artifact (raw bytes, text/html). The scope + entry live
// in the URL PATH (not a query string) so the document URL ends at the real nested
// file — that's what lets a multi-file artifact's RELATIVE refs (assets/atlas.css,
// pages/x.html) resolve against the right artifact dir instead of losing the scope.
// Each segment is encoded individually; the entry's own '/' separators are preserved.
function fileSrc(session: string, a: Artifact): string {
  const seg = (s: string) => encodeURIComponent(s);
  const entry = (a.entry || 'index.html').split('/').map(seg).join('/');
  return `/api/artifacts/file/${seg(a.project ?? '')}/${seg(a.feature ?? '')}/${seg(session)}/${seg(a.slug)}/${entry}`;
}

export default function ArtifactsTab({ session }: { session: SessionSummary }) {
  const { onMessage } = useFleetSocket();
  const sessionId = session.id;
  const idRef = useRef(sessionId);
  idRef.current = sessionId;

  const [state, setState] = useState<ListState>({ kind: 'loading' });
  const [selected, setSelected] = useState<string | null>(null);
  const [autoOpened, setAutoOpened] = useState<string | null>(null);
  const fadeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Fetch the session's artifacts. Returns the list so callers can act on it (e.g.
  // an auto-open broadcast wants to select the just-announced slug after refetch).
  const load = useCallback(async (): Promise<Artifact[]> => {
    const res = await fetch(`/api/artifacts?session=${encodeURIComponent(idRef.current)}`);
    if (!res.ok) throw new Error(`${res.status}`);
    const data = (await res.json()) as { artifacts: Artifact[] };
    return data.artifacts ?? [];
  }, []);

  // Initial / session-change load. Selects the first artifact if none chosen.
  useEffect(() => {
    let cancelled = false;
    setState({ kind: 'loading' });
    setSelected(null);
    (async () => {
      try {
        const artifacts = await load();
        if (cancelled) return;
        setState({ kind: 'ready', artifacts });
        setSelected((cur) => cur ?? (artifacts[0]?.slug ?? null));
      } catch (e) {
        if (!cancelled) setState({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
      }
    })();
    return () => { cancelled = true; };
  }, [load, sessionId]);

  // Live auto-open: a {type:'artifact'} frame for THIS session refetches, selects the
  // announced slug, and flashes the indicator. A frame for ANOTHER session is ignored
  // (does not change this tab's iframe).
  useEffect(() => {
    const off = onMessage('artifact', (msg) => {
      if (msg.sessionId !== idRef.current) return;
      (async () => {
        try {
          const artifacts = await load();
          setState({ kind: 'ready', artifacts });
          setSelected(msg.slug);
          setAutoOpened(msg.slug);
          if (fadeTimer.current) clearTimeout(fadeTimer.current);
          fadeTimer.current = setTimeout(() => setAutoOpened(null), 3000);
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
      .then((artifacts) => { setState({ kind: 'ready', artifacts }); setSelected((c) => c ?? (artifacts[0]?.slug ?? null)); })
      .catch((e) => setState({ kind: 'error', message: e instanceof Error ? e.message : String(e) }));
  }, [load]);

  const artifacts = state.kind === 'ready' ? state.artifacts : [];
  const current = artifacts.find((a) => a.slug === selected) ?? null;

  return (
    <div className="h-full flex flex-col bg-bg-1 min-w-0" data-testid="artifacts-tab">
      {/* Header: comment-style label + auto-opened indicator. */}
      <div className="px-3 py-2 border-b border-border-1 flex items-baseline gap-2 shrink-0">
        <span className="font-mono text-text-3 text-[10px]">
          # artifacts · self-contained html, light-on-dark
        </span>
        {autoOpened && (
          <span
            data-testid="artifacts-autoopened"
            className="ml-auto font-mono text-[10px] text-accent border border-accent/50 rounded-sm px-1.5 py-0.5 animate-[fadeOut_3s_ease-in-out_forwards]"
            title={`auto-opened ${autoOpened}`}
          >
            ↳ auto-opened
          </span>
        )}
      </div>

      <div className="flex-1 flex min-h-0">
        {/* File switcher rail. */}
        <div className="w-44 shrink-0 border-r border-border-1 overflow-auto p-2" data-testid="artifacts-switcher">
          {state.kind === 'loading' && (
            <div className="font-mono text-text-3 text-[11px] py-1">loading…</div>
          )}
          {state.kind === 'error' && (
            <div className="font-mono text-err text-[11px] py-1">
              load failed: {state.message}
              <button
                type="button"
                onClick={retry}
                className="block mt-1.5 px-2 py-1 rounded-sm border border-border-2 text-text-2 hover:border-accent hover:text-text-1 transition-colors"
              >
                retry
              </button>
            </div>
          )}
          {state.kind === 'ready' && artifacts.length === 0 && (
            <div className="font-mono text-text-3 text-[11px] italic py-1" data-testid="artifacts-empty">
              # no artifacts yet
            </div>
          )}
          {state.kind === 'ready' && artifacts.length > 0 && (
            <ul className="flex flex-col gap-1.5">
              {artifacts.map((a) => {
                const isSel = a.slug === selected;
                return (
                  <li key={a.slug}>
                    <button
                      type="button"
                      data-testid={`artifact-item-${a.slug}`}
                      data-selected={isSel ? 'true' : 'false'}
                      onClick={() => setSelected(a.slug)}
                      className={
                        'w-full text-left px-2 py-1.5 rounded-sm border bg-bg-0/40 transition-colors '
                        + (isSel
                          ? 'border-accent text-text-1'
                          : 'border-border-1 text-text-2 hover:border-accent hover:text-text-1')
                      }
                    >
                      <span className="flex items-baseline gap-1.5">
                        <span className={'text-[10px] ' + (isSel ? 'text-accent' : 'text-text-3')}>▸</span>
                        <span className="flex-1 min-w-0 text-xs truncate">{a.title}</span>
                      </span>
                      <span className="block text-[10px] text-text-3 truncate mt-0.5">{a.slug}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* The artifact stage: a 2px-bordered light iframe (Appendix A). */}
        <div className="flex-1 min-w-0 p-3 flex">
          {current ? (
            <iframe
              key={current.slug}
              data-testid="artifact-iframe"
              data-slug={current.slug}
              title={current.title}
              src={fileSrc(sessionId, current)}
              className="flex-1 w-full h-full rounded-sm bg-white"
              style={{ border: '2px solid var(--border-2)' }}
            />
          ) : (
            <div
              data-testid="artifacts-stage-empty"
              className="flex-1 grid place-items-center font-mono text-text-3 text-[11px] rounded-sm"
              style={{ border: '2px dashed var(--border-2)' }}
            >
              # select an artifact
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

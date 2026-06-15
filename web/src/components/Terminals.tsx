// Keeps EVERY session's <Terminal> mounted simultaneously and toggles which one
// is active (visible). Switching is a pure visibility toggle inside each Terminal
// — terminals are never conditionally rendered, because unmounting/remounting the
// active one would re-attach and double-replay its scrollback.
//
// v6 §4e — live-server surfacing. Detected localhost ports are DURABLE (P3 persisted them
// to meta.livePorts → summarize() → the session summary), so the chip / Live pane re-appear
// on reload/attach for ANY session, not just the one that caught the transient `port-detected`
// frame. We still handle the live frame (instant chip when a server first boots). When the
// `liveServer` setting is ON, a detected port auto-registers as a `url` artifact (POST
// /api/artifacts/url) — surfaced in the Artifacts panel by the existing artifact WS frame —
// AND opens a dedicated "Live" pane (the proxied iframe over /api/live/<port>). When OFF, the
// durable chip is offered. Clicking a localhost URL in the terminal (web-links addon) opens
// the same Live pane.
import { useCallback, useEffect, useRef, useState } from 'react';
import Terminal from './Terminal';
import Empty from './states/Empty';
import { useTowerSocket } from '../hooks/useTowerSocket';
import { sessionViewOnly } from '../lib/projectState';
import type { Feature, SessionSummary } from '../types';

interface TerminalsProps {
  sessions: SessionSummary[];
  activeId: string | null;
  onNewSession?: () => void;
  // §7 — features drive the view-only derivation: a session whose project was removed from its
  // feature (disabled lane) gets a read-only terminal.
  features?: Feature[];
  // §4e — gates auto-open of the live url artifact + Live pane (the `liveServer` setting). When
  // false, a detected port surfaces the durable chip only.
  liveServer?: boolean;
}

export default function Terminals({ sessions, activeId, onNewSession, features = [], liveServer = false }: TerminalsProps) {
  const { onMessage } = useTowerSocket();
  const activeSession = sessions.find((s) => s.id === activeId) ?? null;

  // The set of ports surfaced for the ACTIVE session: durable (meta.livePorts from the summary)
  // unioned with any live `port-detected` frame caught this page-load. A Set keyed by port keeps
  // it idempotent across reloads and re-broadcasts.
  const [livePorts, setLivePorts] = useState<number[]>([]);
  // The port whose Live preview pane is open (null = no pane). The chip / a clicked URL set it.
  const [livePane, setLivePane] = useState<number | null>(null);
  // Ports we've already auto-registered as url artifacts this page-load (don't re-POST).
  const autoRegistered = useRef<Set<string>>(new Set());
  // The active session at the moment a registration POST was issued — so a post-resolve
  // setLivePane never pops a pane for a session you've since switched away from.
  const activeIdRef = useRef<string | null>(activeId);
  activeIdRef.current = activeId;

  // Seed/refresh the durable port set from the active session summary (re-runs on reload/switch).
  useEffect(() => {
    setLivePane(null); // a new active session closes any open Live pane
    setLivePorts(Array.isArray(activeSession?.livePorts) ? [...activeSession!.livePorts] : []);
  }, [activeId, activeSession?.livePorts]);

  // Auto-register a detected port as a url artifact + open the Live pane. Idempotent per
  // (session,port) this page-load; the server dedupes the artifact by session+port. For a port
  // NOT yet registered we open the pane only AFTER the POST resolves — the /api/live proxy
  // allowlists by registered url artifact, so opening the iframe before registration completes
  // would 403 for a tick. An already-registered port (durable / re-open) opens instantly.
  const autoOpenPort = useCallback((sessionId: string, port: number) => {
    const key = `${sessionId}:${port}`;
    if (autoRegistered.current.has(key)) { setLivePane(port); return; }
    autoRegistered.current.add(key);
    const open = () => { if (activeIdRef.current === sessionId) setLivePane(port); };
    fetch('/api/artifacts/url', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session: sessionId, port }),
    })
      .then(open)
      .catch(open); // still show the pane; the chip remains as a fallback
  }, []);

  // Live `port-detected` frame for the ACTIVE session: union into the durable set, and auto-open
  // when the setting is on (so a server booting WHILE you watch surfaces instantly).
  useEffect(() => {
    return onMessage('port-detected', (m) => {
      if (m.sessionId !== activeId) return;
      setLivePorts((prev) => (prev.includes(m.port) ? prev : [...prev, m.port]));
      if (liveServer) autoOpenPort(m.sessionId, m.port);
    });
  }, [onMessage, activeId, liveServer, autoOpenPort]);

  // §4e step 3 — a localhost link clicked in the terminal opens the Live pane (through the proxy);
  // external links are handled by the addon (open normally). Registers the port too so the proxy
  // allowlists it.
  const onLocalLink = useCallback((port: number) => {
    if (activeId) autoOpenPort(activeId, port);
    else setLivePane(port);
  }, [activeId, autoOpenPort]);

  return (
    <div className="relative h-full w-full bg-bg-terminal" data-testid="terminals">
      {sessions.filter((s) => s.running !== false).map((s) => {
        const vo = sessionViewOnly(s, features);
        return (
          <Terminal
            key={s.id}
            session={s}
            active={s.id === activeId}
            readOnly={vo.readOnly}
            readOnlyLabel={vo.label}
            onLocalLink={s.id === activeId ? onLocalLink : undefined}
          />
        );
      })}
      {sessions.length === 0 && (
        <Empty
          label="# no session"
          hint="Pick a project from the rail to start a session."
          actionLabel="+ new session"
          onAction={onNewSession}
        />
      )}

      {/* §4e Live preview pane — a proxied iframe over the still-live terminal (terminals stay
          mounted beneath; this is an overlay, not a re-render). Closable back to the chip. */}
      {livePane != null && activeId && (
        <div data-testid="live-pane" className="absolute inset-0 z-20 flex flex-col bg-bg-0">
          <div className="flex items-center gap-2 px-3 py-1.5 border-b border-border-1 bg-bg-1 shrink-0">
            <span className="text-ok text-xs">●</span>
            <span className="font-mono text-text-1 text-xs">Live server :{livePane}</span>
            <a
              href={`/api/live/${livePane}/`} target="_blank" rel="noreferrer"
              data-testid="live-pane-open" className="font-mono text-[10px] text-accent hover:underline"
            >open ↗</a>
            <button
              type="button" data-testid="live-pane-close" aria-label="Close live preview"
              className="ml-auto font-mono text-text-3 text-xs hover:text-text-1"
              onClick={() => setLivePane(null)}
            >✕</button>
          </div>
          <iframe
            data-testid="live-pane-frame"
            title={`Live server :${livePane}`}
            src={`/api/live/${livePane}/`}
            className="flex-1 min-h-0 w-full bg-white"
            sandbox="allow-scripts allow-forms allow-same-origin allow-popups"
          />
        </div>
      )}

      {/* §4e durable chip — re-appears on reload/attach for any session with detected ports.
          When the setting is OFF (no auto-open) this is the affordance; when ON, it also lets you
          re-open the Live pane after closing it. Hidden while the Live pane is open. */}
      {livePane == null && activeId && livePorts.length > 0 && (
        <div data-testid="port-chip" className="absolute bottom-3 right-3 z-10 flex items-center gap-2 bg-bg-1 border border-border-2 rounded-md px-3 py-1.5 text-xs">
          <span className="text-ok">●</span>
          {livePorts.map((port) => (
            <button
              key={port}
              type="button"
              data-testid={`port-chip-open-${port}`}
              className="text-accent font-mono hover:underline"
              title={`Preview the live server on :${port}`}
              onClick={() => onLocalLink(port)}
            >:{port}</button>
          ))}
          <span className="text-text-3">live</span>
        </div>
      )}
    </div>
  );
}

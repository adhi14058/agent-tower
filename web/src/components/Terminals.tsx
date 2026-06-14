// Keeps EVERY session's <Terminal> mounted simultaneously and toggles which one
// is active (visible). Switching is a pure visibility toggle inside each Terminal
// — terminals are never conditionally rendered, because unmounting/remounting the
// active one would re-attach and double-replay its scrollback.
import { useEffect, useState } from 'react';
import Terminal from './Terminal';
import Empty from './states/Empty';
import { useTowerSocket } from '../hooks/useTowerSocket';
import type { SessionSummary } from '../types';

interface TerminalsProps {
  sessions: SessionSummary[];
  activeId: string | null;
  onNewSession?: () => void;
}

export default function Terminals({ sessions, activeId, onNewSession }: TerminalsProps) {
  // Live-server (Artifacts v2): a `port-detected` frame for the ACTIVE session surfaces a
  // dismissible chip that promotes the localhost server to a `url` artifact (one POST).
  const { onMessage } = useTowerSocket();
  const [detected, setDetected] = useState<{ port: number } | null>(null);
  useEffect(() => {
    setDetected(null); // a new active session starts with no pending chip
    return onMessage('port-detected', (m) => { if (m.sessionId === activeId) setDetected({ port: m.port }); });
  }, [onMessage, activeId]);

  return (
    <div className="relative h-full w-full bg-bg-terminal" data-testid="terminals">
      {sessions.filter((s) => s.running !== false).map((s) => (
        <Terminal key={s.id} session={s} active={s.id === activeId} />
      ))}
      {sessions.length === 0 && (
        <Empty
          label="# no session"
          hint="Pick a project from the rail to start a session."
          actionLabel="+ new session"
          onAction={onNewSession}
        />
      )}
      {detected && activeId && (
        <div data-testid="port-chip" className="absolute bottom-3 right-3 z-10 flex items-center gap-2 bg-bg-1 border border-border-2 rounded-md px-3 py-1.5 text-xs">
          <span className="text-ok">●</span> detected :{detected.port}
          <button
            type="button"
            data-testid="port-chip-open"
            className="text-accent"
            onClick={async () => {
              await fetch('/api/artifacts/url', {
                method: 'POST', headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ session: activeId, port: detected.port }),
              });
              setDetected(null);
            }}
          >open as artifact</button>
          <button type="button" data-testid="port-chip-dismiss" className="text-text-3" onClick={() => setDetected(null)}>✕</button>
        </div>
      )}
    </div>
  );
}

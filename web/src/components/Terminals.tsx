// Keeps EVERY session's <Terminal> mounted simultaneously and toggles which one
// is active (visible). Switching is a pure visibility toggle inside each Terminal
// — terminals are never conditionally rendered, because unmounting/remounting the
// active one would re-attach and double-replay its scrollback.
import Terminal from './Terminal';
import Empty from './states/Empty';
import type { SessionSummary } from '../types';

interface TerminalsProps {
  sessions: SessionSummary[];
  activeId: string | null;
  onNewSession?: () => void;
}

export default function Terminals({ sessions, activeId, onNewSession }: TerminalsProps) {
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
    </div>
  );
}

// The watch-terminal LAYER for the Ops page. One shared xterm per op that owns an
// internal-pool PTY (a semantic op's `sessionId`), all kept mounted, with the
// selected op's terminal visible — exactly like Terminals.tsx. Keeping them mounted
// preserves the attach-once invariant (CLAUDE.md): re-selecting an op toggles
// visibility, never re-attaches, so scrollback is never double-replayed.
//
// Ops/internal sessions are `reserved` and hidden from GET /api/sessions, so we
// can't look them up in App's session list. Terminal only ever reads session.id,
// and the WS `attach` resolves the id against the live server registry (where the
// reserved session DOES exist), so a synthesized minimal SessionSummary is enough.
import Terminal from '../components/Terminal';
import type { OpRecord, SessionSummary } from '../types';

// A minimal stand-in: the only field Terminal touches is `id`. Cast through unknown
// so we don't fabricate the whole SessionSummary surface for a field that's unused.
function watchSession(sessionId: string): SessionSummary {
  return { id: sessionId } as unknown as SessionSummary;
}

interface OpsWatchTerminalsProps {
  ops: OpRecord[];        // every known op (any state)
  selectedId: string | null;
}

export default function OpsWatchTerminals({ ops, selectedId }: OpsWatchTerminalsProps) {
  // De-dupe by sessionId (an op keeps the same sessionId across requeues) and keep
  // only ops that actually spawned a PTY.
  const seen = new Set<string>();
  const sessionIds: string[] = [];
  for (const op of ops) {
    if (!op.sessionId || seen.has(op.sessionId)) continue;
    seen.add(op.sessionId);
    sessionIds.push(op.sessionId);
  }

  const selectedSessionId = ops.find((o) => o.id === selectedId)?.sessionId ?? null;

  return (
    <>
      {sessionIds.map((sessionId) => (
        <Terminal
          key={sessionId}
          session={watchSession(sessionId)}
          active={sessionId === selectedSessionId}
          readOnly  // §7d: ops watch is view-only — observe the PTY, never drive it
        />
      ))}
    </>
  );
}

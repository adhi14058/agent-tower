// The per-session Memory tab (Plan 2, Task 10). Fills the TabbedPanel `memory` slot.
//
// It renders the SESSION's layered memory model BROAD-ON-TOP: preferences →
// project → feature → session (precedence runs the other way — session is the
// most-specific/winning layer — but we stack broad first so context reads top-down).
// Each layer recalls its scope's notes via GET /api/memory/:scope, freshness-stamps
// the layer (`as of <newest note> · N notes`, computed client-side since the broad
// digests are Plan 4 and absent), de-emphasizes superseded notes, and turns
// `[[link]]` references into clickable backlinks that open the target in the Vault.
//
// Live: a `memory` WS frame for THIS session re-fetches the affected layer (the
// broadcast reaches us because the session's terminal is attached — invariant 1).
//
// Phosphor (Appendix A): mono everywhere, comment-style `# scope` section labels in
// --text-3, no filled buttons (1px border, accent on hover), near-square radii.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { MemoryNote, MemoryScope, RecallResult, SessionSummary } from '../../types';
import { useFleetSocket } from '../../hooks/useFleetSocket';
import { openInVault } from '../../lib/vaultNav';

// Broad-on-top order. `preferences` is global (no session route on the server side
// for recall — VALID_SCOPES rejects it with 400 — so we fetch it tolerantly and it
// degrades to an empty layer rather than crashing).
const LAYERS: { scope: MemoryScope; label: string; note: string }[] = [
  { scope: 'preferences', label: '# preferences', note: 'global, broadest' },
  { scope: 'project', label: '# project', note: 'this project' },
  { scope: 'feature', label: '# feature', note: 'this feature' },
  { scope: 'session', label: '# session', note: 'this session — most specific' },
];

// Parse `[[target]]` spans out of a string into alternating text/link tokens.
type Token = { kind: 'text'; value: string } | { kind: 'link'; target: string };
function tokenizeLinks(text: string): Token[] {
  const out: Token[] = [];
  const re = /\[\[([^\]]+)\]\]/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push({ kind: 'text', value: text.slice(last, m.index) });
    out.push({ kind: 'link', target: m[1].trim() });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ kind: 'text', value: text.slice(last) });
  return out;
}

// Resolve a `[[target]]` to a vault-root-relative path, given sibling notes for
// best-effort matching. The backlink may be a bare id, a basename, or a full path.
function resolveLink(target: string, notes: MemoryNote[]): string | null {
  const t = target.replace(/\.md$/, '');
  // Exact path or basename match against the loaded notes.
  const hit = notes.find((n) => {
    const base = n.path.split('/').pop()?.replace(/\.md$/, '') ?? '';
    return n.path === target || n.path === `${t}.md` || base === t;
  });
  if (hit) return hit.path;
  // Fall back to treating it as already a vault-rel path.
  return target.includes('/') ? target : null;
}

// A freshness stamp matching the digest header convention: `as of <ISO> · N notes`.
function freshnessStamp(notes: MemoryNote[]): string {
  const n = notes.length;
  const newest = notes
    .map((x) => x.created)
    .filter((x): x is string => !!x)
    .sort()
    .pop();
  const when = newest ? new Date(newest).toLocaleString() : '—';
  return `as of ${when} · ${n} ${n === 1 ? 'note' : 'notes'}`;
}

function NoteText({ text, siblings }: { text: string; siblings: MemoryNote[] }) {
  const tokens = tokenizeLinks(text);
  return (
    <>
      {tokens.map((tok, i) =>
        tok.kind === 'text' ? (
          <span key={i}>{tok.value}</span>
        ) : (
          <button
            key={i}
            type="button"
            data-testid="memory-backlink"
            title={`Open [[${tok.target}]] in Vault`}
            onClick={() => {
              const resolved = resolveLink(tok.target, siblings);
              if (resolved) openInVault(resolved);
            }}
            className="text-accent border-b border-dashed border-accent/60 hover:border-accent transition-colors"
          >
            [[{tok.target}]]
          </button>
        ),
      )}
    </>
  );
}

function NoteRow({ note, siblings }: { note: MemoryNote; siblings: MemoryNote[] }) {
  return (
    <li
      data-testid="memory-note"
      data-superseded={note.superseded ? 'true' : 'false'}
      className={
        'px-2 py-1.5 rounded-sm border border-border-1 bg-bg-0/40 ' +
        (note.superseded ? 'opacity-40 line-through decoration-text-3/60' : '')
      }
    >
      <div className="text-text-1 text-xs leading-snug break-words">
        <NoteText text={note.title} siblings={siblings} />
        {note.superseded && (
          <span className="ml-1.5 text-[10px] text-text-3 no-underline">(superseded)</span>
        )}
      </div>
      {note.summary && (
        <div className="text-text-2 text-[11px] leading-snug mt-0.5 break-words">
          <NoteText text={note.summary} siblings={siblings} />
        </div>
      )}
    </li>
  );
}

type LayerState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; notes: MemoryNote[]; truncated: boolean };

function ScopeLayer({
  scope,
  label,
  note,
  sessionId,
  bump,
}: {
  scope: MemoryScope;
  label: string;
  note: string;
  sessionId: string;
  bump: number; // increments to force a re-fetch (WS live-update)
}) {
  const [state, setState] = useState<LayerState>({ kind: 'loading' });
  const [open, setOpen] = useState(scope === 'session'); // session expanded by default

  useEffect(() => {
    let cancelled = false;
    setState({ kind: 'loading' });
    (async () => {
      try {
        const res = await fetch(
          `/api/memory/${scope}?sessionId=${encodeURIComponent(sessionId)}`,
        );
        if (!res.ok) {
          // The server rejects `preferences` recall (400) and unknown ids (404).
          // Treat both as an empty layer — never crash the tab.
          if (!cancelled) setState({ kind: 'ready', notes: [], truncated: false });
          return;
        }
        const data = (await res.json()) as RecallResult;
        if (!cancelled) {
          setState({ kind: 'ready', notes: data.notes ?? [], truncated: !!data.truncated });
        }
      } catch (e) {
        if (!cancelled) setState({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
      }
    })();
    return () => { cancelled = true; };
  }, [scope, sessionId, bump]);

  const count = state.kind === 'ready' ? state.notes.length : null;

  return (
    <section className="border-b border-border-1" data-testid={`memory-layer-${scope}`}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full flex items-baseline gap-2 px-3 py-2 text-left hover:bg-bg-2/40 transition-colors"
      >
        <span className="font-mono text-text-3 text-xs shrink-0" data-testid={`memory-label-${scope}`}>
          {label}
        </span>
        <span className="font-mono text-text-2 text-[11px] truncate" data-testid={`memory-stamp-${scope}`}>
          {state.kind === 'ready' ? freshnessStamp(state.notes) : state.kind === 'loading' ? 'loading…' : 'unavailable'}
        </span>
        <span className="ml-auto font-mono text-text-3 text-[11px] shrink-0">
          {count != null ? `${count} ${count === 1 ? 'note' : 'notes'} ${open ? '▾' : '▸'}` : ''}
        </span>
      </button>

      {open && (
        <div className="px-3 pb-2.5">
          <div className="font-mono text-[10px] text-text-3 mb-1.5 select-none">{note}</div>
          {state.kind === 'loading' && (
            <div className="font-mono text-text-3 text-[11px] py-1">recalling…</div>
          )}
          {state.kind === 'error' && (
            <div className="font-mono text-err text-[11px] py-1">recall failed: {state.message}</div>
          )}
          {state.kind === 'ready' && state.notes.length === 0 && (
            <div className="font-mono text-text-3 text-[11px] italic py-1" data-testid={`memory-empty-${scope}`}>
              no notes at this scope yet
            </div>
          )}
          {state.kind === 'ready' && state.notes.length > 0 && (
            <ul className="flex flex-col gap-1.5">
              {state.notes.map((n) => (
                <NoteRow key={n.path} note={n} siblings={state.notes} />
              ))}
              {state.truncated && (
                <li className="font-mono text-text-3 text-[10px] italic">…more (truncated)</li>
              )}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

export default function MemoryTab({ session }: { session: SessionSummary }) {
  const { onMessage } = useFleetSocket();
  // A per-scope bump counter; a `memory` WS frame for our session increments the
  // matching layer (and always the session layer, since the session digest is
  // rebuilt on every write) to force a re-recall.
  const [bumps, setBumps] = useState<Record<MemoryScope, number>>({
    preferences: 0, project: 0, feature: 0, session: 0,
  });
  const sessionId = session.id;
  const idRef = useRef(sessionId);
  idRef.current = sessionId;

  const bumpScope = useCallback((scope: MemoryScope) => {
    setBumps((prev) => ({ ...prev, [scope]: prev[scope] + 1, session: prev.session + 1 }));
  }, []);

  useEffect(() => {
    const off = onMessage('memory', (msg) => {
      if (msg.sessionId !== idRef.current) return;
      bumpScope(msg.scope);
    });
    return off;
  }, [onMessage, bumpScope]);

  return (
    <div className="h-full overflow-auto bg-bg-1" data-testid="memory-tab">
      <div className="px-3 py-2 border-b border-border-1">
        <div className="font-mono text-text-3 text-[10px] leading-relaxed">
          # memory · broad → specific (precedence: session &gt; feature &gt; project &gt; preferences)
        </div>
      </div>
      {LAYERS.map((l) => (
        <ScopeLayer
          key={l.scope}
          scope={l.scope}
          label={l.label}
          note={l.note}
          sessionId={sessionId}
          bump={bumps[l.scope]}
        />
      ))}
    </div>
  );
}

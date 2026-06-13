// Per-session Memory tab (Plan 3 §6.3, surfacing Plan 2). Fills the `memory` slot.
//
// Renders the layered memory model BROAD-ON-TOP: preferences → project → feature
// (NO session layer — the flat-vault redesign removed it; memory lives at the feature
// layer). preferences/project show recalled notes; the FEATURE layer shows the
// append-only RUNNING LOG (newest-first, from GET /api/memory/feature/log) with an
// `_archive` collapsible. A pending-injection indicator (`⟳ N memory updates inject
// next turn`) shows when peer deltas are queued for this session's next turn.
//
// Live: a `memory` WS frame for THIS session re-fetches the affected layer; a frame
// carrying `pending:true` flips the pending indicator.
//
// `[[link]]` references resolve to a vault-rel note path (scope+key+id) and open the
// note in the Vault page.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { MemoryLogResult, MemoryNote, MemoryScope, RecallResult, SessionSummary } from '../../types';
import { useFleetSocket } from '../../hooks/useFleetSocket';
import { openInVault } from '../../lib/vaultNav';

// Broad-on-top order (no session).
const LAYERS: { scope: MemoryScope; label: string; note: string }[] = [
  { scope: 'preferences', label: '# preferences', note: 'global, broadest' },
  { scope: 'project', label: '# project', note: 'this project' },
  { scope: 'feature', label: '# feature', note: 'this feature — running log' },
];

// Build the vault-root-relative path for a note, mirroring lib/vault/layout.js#memoryDir.
function notePath(scope: MemoryScope, key: string, id: string): string {
  const file = `${id}.md`;
  if (scope === 'feature') return `memory/feature/${key}/${file}`;
  if (scope === 'project') return `memory/project/${key}/${file}`;
  return `preferences/${file}`;
}

// Parse `[[target]]` spans into alternating text/link tokens.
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

// Resolve a `[[target]]` to a vault-rel path. Match a sibling note by id/title first;
// else, if the target already looks like a path, pass it through.
function resolveLink(target: string, scope: MemoryScope, key: string, siblings: MemoryNote[]): string | null {
  const t = target.replace(/\.md$/, '');
  const hit = siblings.find((n) => n.id === t || n.title === target || n.title === t);
  if (hit) return notePath(scope, key, hit.id);
  return target.includes('/') ? target : null;
}

function freshnessStamp(notes: MemoryNote[]): string {
  const n = notes.length;
  const newest = notes.map((x) => x.created).filter((x): x is string => !!x).sort().pop();
  const when = newest ? new Date(newest).toLocaleString() : '—';
  return `as of ${when} · ${n} ${n === 1 ? 'note' : 'notes'}`;
}

function NoteText({ text, scope, scopeKey, siblings }: { text: string; scope: MemoryScope; scopeKey: string; siblings: MemoryNote[] }) {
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
            onClick={() => { const r = resolveLink(tok.target, scope, scopeKey, siblings); if (r) openInVault(r); }}
            className="text-accent border-b border-dashed border-accent/60 hover:border-accent transition-colors"
          >
            [[{tok.target}]]
          </button>
        ),
      )}
    </>
  );
}

function NoteRow({ note, scope, scopeKey, siblings }: { note: MemoryNote; scope: MemoryScope; scopeKey: string; siblings: MemoryNote[] }) {
  return (
    <li
      data-testid="memory-note"
      data-superseded={note.superseded ? 'true' : 'false'}
      className={'px-2 py-1.5 rounded-sm border border-border-1 bg-bg-0/40 ' + (note.superseded ? 'opacity-40 line-through decoration-text-3/60' : '')}
    >
      <div className="text-text-1 text-xs leading-snug break-words font-ui">
        <NoteText text={note.title} scope={scope} scopeKey={scopeKey} siblings={siblings} />
        {note.superseded && <span className="ml-1.5 text-[10px] text-text-3 no-underline">(superseded)</span>}
      </div>
      {note.summary && (
        <div className="text-text-2 text-[11px] leading-snug mt-0.5 break-words font-ui">
          <NoteText text={note.summary} scope={scope} scopeKey={scopeKey} siblings={siblings} />
        </div>
      )}
      {note.sessionId && (
        <div className="mt-1 font-mono text-[10px] text-text-3" data-testid="memory-note-session">↳ {note.sessionId.slice(0, 8)}</div>
      )}
    </li>
  );
}

type LayerData =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; notes: MemoryNote[]; archivedCount: number; key: string };

function ScopeLayer({
  scope, label, note, session, bump, defaultOpen,
}: {
  scope: MemoryScope;
  label: string;
  note: string;
  session: SessionSummary;
  bump: number;
  defaultOpen: boolean;
}) {
  const [state, setState] = useState<LayerData>({ kind: 'loading' });
  const [open, setOpen] = useState(defaultOpen);
  const [showArchive, setShowArchive] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setState({ kind: 'loading' });
    (async () => {
      try {
        if (scope === 'feature') {
          // Feature layer = the chronological running log (newest-first) + archive count.
          const res = await fetch(`/api/memory/feature/log?key=${encodeURIComponent(session.feature)}`);
          if (!res.ok) { if (!cancelled) setState({ kind: 'ready', notes: [], archivedCount: 0, key: session.feature }); return; }
          const data = (await res.json()) as MemoryLogResult;
          if (!cancelled) setState({ kind: 'ready', notes: data.notes ?? [], archivedCount: data.archivedCount ?? 0, key: data.key ?? session.feature });
        } else {
          const res = await fetch(`/api/memory/${scope}?sessionId=${encodeURIComponent(session.id)}`);
          if (!res.ok) { if (!cancelled) setState({ kind: 'ready', notes: [], archivedCount: 0, key: scope === 'project' ? session.project : '' }); return; }
          const data = (await res.json()) as RecallResult;
          if (!cancelled) setState({ kind: 'ready', notes: data.notes ?? [], archivedCount: 0, key: data.key ?? '' });
        }
      } catch (e) {
        if (!cancelled) setState({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
      }
    })();
    return () => { cancelled = true; };
  }, [scope, session.id, session.feature, session.project, bump]);

  const count = state.kind === 'ready' ? state.notes.length : null;
  const scopeKey = state.kind === 'ready' ? state.key : '';

  return (
    <section className="border-b border-border-1" data-testid={`memory-layer-${scope}`}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full flex items-baseline gap-2 px-3 py-2 text-left hover:bg-bg-2/40 transition-colors"
      >
        <span className="font-mono text-text-3 text-xs shrink-0" data-testid={`memory-label-${scope}`}>{label}</span>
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
          {state.kind === 'loading' && <div className="font-mono text-text-3 text-[11px] py-1">recalling…</div>}
          {state.kind === 'error' && <div className="font-mono text-err text-[11px] py-1">recall failed: {state.message}</div>}
          {state.kind === 'ready' && state.notes.length === 0 && (
            <div className="font-mono text-text-3 text-[11px] italic py-1" data-testid={`memory-empty-${scope}`}>no notes at this scope yet</div>
          )}
          {state.kind === 'ready' && state.notes.length > 0 && (
            <ul className="flex flex-col gap-1.5" data-testid={`memory-notes-${scope}`}>
              {state.notes.map((n) => <NoteRow key={n.id} note={n} scope={scope} scopeKey={scopeKey} siblings={state.notes} />)}
            </ul>
          )}
          {scope === 'feature' && state.kind === 'ready' && state.archivedCount > 0 && (
            <div className="mt-2">
              <button
                type="button"
                data-testid="memory-archive-toggle"
                onClick={() => setShowArchive((v) => !v)}
                className="font-mono text-[10px] text-text-3 hover:text-text-1 transition-colors"
              >
                {showArchive ? '▾' : '▸'} _archive ({state.archivedCount})
              </button>
              {showArchive && (
                <div data-testid="memory-archive" className="mt-1 font-mono text-[10px] text-text-3 italic">
                  {state.archivedCount} consolidated note{state.archivedCount === 1 ? '' : 's'} archived — open in Vault to browse.
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

export default function MemoryTab({ session }: { session: SessionSummary }) {
  const { onMessage } = useFleetSocket();
  const [bumps, setBumps] = useState<Record<MemoryScope, number>>({ preferences: 0, project: 0, feature: 0 });
  // Pending peer deltas waiting for this session's next turn. Seeded from the summary,
  // flipped live by a `memory` frame with `pending:true`.
  const [livePending, setLivePending] = useState(false);
  const idRef = useRef(session.id);
  idRef.current = session.id;

  // A new active session: reset the live pending flag (props carry the truth).
  useEffect(() => { setLivePending(false); }, [session.id]);

  const bumpScope = useCallback((scope: MemoryScope) => {
    setBumps((prev) => ({ ...prev, [scope]: (prev[scope] ?? 0) + 1, feature: prev.feature + 1 }));
  }, []);

  useEffect(() => {
    const off = onMessage('memory', (msg) => {
      if (msg.sessionId !== idRef.current) return;
      if (msg.pending) { setLivePending(true); return; }
      if (msg.scope) bumpScope(msg.scope);
    });
    return off;
  }, [onMessage, bumpScope]);

  const pendingCount = session.pendingCount ?? 0;
  const showPending = !!session.pendingMemory || livePending;

  return (
    <div className="h-full overflow-auto bg-bg-1" data-testid="memory-tab">
      <div className="px-3 py-2 border-b border-border-1">
        <div className="font-mono text-text-3 text-[10px] leading-relaxed">
          # memory · broad → specific (precedence: feature &gt; project &gt; preferences)
        </div>
        {showPending && (
          <div
            data-testid="memory-pending"
            className="mt-1.5 inline-flex items-center gap-1.5 px-2 py-0.5 rounded-pill border border-accent/60 text-accent font-mono text-[10px]"
            title="Queued peer memory will inject into this session's next prompt"
          >
            <span className="animate-pulse">⟳</span>
            {pendingCount > 0 ? `${pendingCount} memory update${pendingCount === 1 ? '' : 's'} inject next turn` : 'memory updates inject next turn'}
          </div>
        )}
      </div>
      {LAYERS.map((l) => (
        <ScopeLayer
          key={l.scope}
          scope={l.scope}
          label={l.label}
          note={l.note}
          session={session}
          bump={bumps[l.scope]}
          defaultOpen={l.scope === 'feature'}
        />
      ))}
    </div>
  );
}

// The ⚒ Ops page — the "Agent Control Tower" rendered as the `internal` project in
// the reused session-layout shell. Three panes, left→right:
//   - the OPS TREE grouped into Running / Queue / Recent (comment-style # labels,
//     a status dot per op, name · short-scope, triggeredBy);
//   - the WATCH-TERMINAL (caller-rendered via renderTerminal(op) — the shared xterm
//     attached to the op's internal-pool PTY); mechanical/sessionless ops get a
//     "mechanical op — see logs" placeholder;
//   - the slim OP-INFO panel (name, scope lock = scopeKeys, state, createdAt, the
//     op's log lines, error if failed, and a 1px-bordered ↺ Retry for needs-you/failed).
//
// Phosphor discipline: mono everywhere, no filled buttons (1px border, accent on
// hover), status colors ONLY from --ok/--warn/--err, near-square radii, no glow.
// Presentational only; data from useOps, actions from props.
import { useEffect, type ReactNode } from 'react';
import type { OpRecord, OpState } from '../types';
import { triggerKind } from './useOps';

// --- status vocabulary -------------------------------------------------------
// One mapping from op state → its dot color token + glyph, used everywhere so the
// tree dot, the panel state line, and the screen-reader label never drift apart.
type DotTone = 'ok' | 'warn' | 'err';

const STATE_TONE: Record<OpState, DotTone> = {
  running: 'ok',
  done: 'ok',
  queued: 'warn',
  'needs-you': 'warn',
  failed: 'err',
};

// ⧖ pending/queued · ◇ running (hollow → in-flight) · ✓ done · ⚠ needs-you · ✕ failed.
const STATE_GLYPH: Record<OpState, string> = {
  queued: '⧖',
  running: '◇',
  done: '✓',
  'needs-you': '⚠',
  failed: '✕',
};

const TONE_TEXT: Record<DotTone, string> = {
  ok: 'text-ok',
  warn: 'text-warn',
  err: 'text-err',
};
const TONE_BG: Record<DotTone, string> = {
  ok: 'bg-ok',
  warn: 'bg-warn',
  err: 'bg-err',
};

const isRetryable = (s: OpState) => s === 'needs-you' || s === 'failed';

// --- §7c trigger taxonomy ----------------------------------------------------
// MANUAL = a person enqueued it (move/archive/merge/rebuild-indexes, or any
// 'you*' trigger); SYSTEM = the server fired it automatically (consolidate when a
// scope exceeds N notes, summarize/reconcile after a conflict resolve, rebuild-graph
// when the vault goes idle). Same hollow-vs-filled-square phosphor vocabulary as the
// status dots — accent for manual, --text-3 for system, no fill.
function TriggerBadge({ triggeredBy }: { triggeredBy: string }) {
  const kind = triggerKind(triggeredBy);
  const manual = kind === 'manual';
  return (
    <span
      data-testid="op-trigger-badge"
      data-trigger-kind={kind}
      title={`triggered by ${triggeredBy}`}
      className={
        'inline-block px-1 rounded-sm border text-[10px] uppercase tracking-wide shrink-0 ' +
        (manual ? 'border-accent text-accent' : 'border-border-2 text-text-3')
      }
    >
      {kind}
    </span>
  );
}

// The legend that explains the manual/system distinction once, at the top of the
// ops tree, so a reader knows what each badge means without hovering every row.
function TriggerLegend() {
  return (
    <div
      data-testid="ops-trigger-legend"
      className="px-2 py-1 mb-1 flex items-center gap-2 text-[10px] text-text-3 border-b border-border-1 select-none"
    >
      <span># trigger:</span>
      <span className="inline-flex items-center gap-1">
        <span className="inline-block px-1 rounded-sm border border-accent text-accent uppercase tracking-wide">manual</span>
        <span>you ran it</span>
      </span>
      <span className="inline-flex items-center gap-1">
        <span className="inline-block px-1 rounded-sm border border-border-2 text-text-3 uppercase tracking-wide">system</span>
        <span>auto</span>
      </span>
    </div>
  );
}

// Collapse a scopeKeys array to a compact label for the tree row. A multi-scope op
// (e.g. move locks both features) shows the first key + a "+N" tail.
function shortScope(scopeKeys: string[]): string {
  if (!scopeKeys || scopeKeys.length === 0) return 'global';
  const [first, ...rest] = scopeKeys;
  return rest.length ? `${first} +${rest.length}` : first;
}

function fmtTime(ms: number | null): string {
  if (!ms) return '—';
  try { return new Date(ms).toLocaleTimeString(); } catch { return '—'; }
}

// --- status dot --------------------------------------------------------------
function StatusDot({ state }: { state: OpState }) {
  const tone = STATE_TONE[state];
  // A queued op pulses faintly so "waiting on a lock" reads as alive, not stuck.
  const animate = state === 'running' ? 'animate-pulse' : '';
  return (
    <span
      data-testid="op-dot"
      data-tone={tone}
      data-state={state}
      aria-hidden
      className={`inline-block w-2 h-2 rounded-full shrink-0 ${TONE_BG[tone]} ${animate}`}
    />
  );
}

// --- one op row in the tree --------------------------------------------------
function OpRow({
  op, selected, onSelect,
}: { op: OpRecord; selected: boolean; onSelect: (id: string) => void }) {
  return (
    <button
      type="button"
      data-testid={`op-row-${op.id}`}
      data-op-name={op.name}
      data-op-state={op.state}
      data-selected={selected ? 'true' : 'false'}
      aria-current={selected ? 'true' : undefined}
      onClick={() => onSelect(op.id)}
      title={`${op.name} · ${shortScope(op.scopeKeys)} · ${op.state}${op.reason ? `\nfired because: ${op.reason}` : ''}`}
      className={
        'w-full text-left px-2 py-1 flex items-center gap-2 font-mono text-xs rounded-sm ' +
        'border transition-colors min-w-0 ' +
        (selected
          ? 'border-accent text-text-1 bg-bg-2'
          : 'border-transparent text-text-2 hover:border-border-2 hover:text-text-1')
      }
    >
      <StatusDot state={op.state} />
      <span className="truncate flex-1 min-w-0">
        <span className="text-text-1">{op.name}</span>
        <span className="text-text-3"> · {shortScope(op.scopeKeys)}</span>
      </span>
      <TriggerBadge triggeredBy={op.triggeredBy} />
    </button>
  );
}

// --- a collapsible tree group (Running / Queue / Recent) ---------------------
function OpGroup({
  label, ops, selectedId, onSelect,
}: { label: string; ops: OpRecord[]; selectedId: string | null; onSelect: (id: string) => void }) {
  return (
    <section className="mb-2" data-testid={`op-group-${label}`}>
      {/* Comment-style section label in --text-3, with a live count. */}
      <div className="px-2 py-1 font-mono text-[11px] text-text-3 flex items-baseline justify-between select-none">
        <span># {label}</span>
        <span aria-hidden>{ops.length}</span>
      </div>
      <div className="flex flex-col gap-px px-1">
        {ops.length === 0 ? (
          <div className="px-2 py-1 font-mono text-[11px] text-text-3 italic">— none</div>
        ) : (
          ops.map((op) => (
            <OpRow key={op.id} op={op} selected={op.id === selectedId} onSelect={onSelect} />
          ))
        )}
      </div>
    </section>
  );
}

// --- a labeled key/value row in the info panel -------------------------------
function InfoRow({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[88px_1fr] gap-2 px-3 py-1 text-xs font-mono">
      <span className="text-text-3">{k}</span>
      <span className="text-text-1 min-w-0 break-words">{children}</span>
    </div>
  );
}

interface OpsPageProps {
  running: OpRecord[];
  queue: OpRecord[];
  recent: OpRecord[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  // The always-mounted watch-terminal LAYER. The caller (App) renders one shared
  // xterm per op-with-a-sessionId, all kept alive, with the selected one visible —
  // mirroring Terminals.tsx so attach() stays once-per-session (re-selecting an op
  // must not re-attach and double-replay, the CLAUDE.md invariant). It sits behind
  // the placeholder, which only covers it when a SESSIONLESS (mechanical) op is
  // selected.
  watchLayer: ReactNode;
  onRetry: (id: string) => void;
}

export default function OpsPage({
  running, queue, recent, selectedId, onSelect, watchLayer, onRetry,
}: OpsPageProps) {
  const all = [...running, ...queue, ...recent];
  const selected = all.find((o) => o.id === selectedId) ?? null;

  // Auto-select the first op so the watch-terminal/info panel are never empty when
  // there is something to show (and the e2e can read the panel without a click).
  useEffect(() => {
    if (!selectedId && all.length > 0) onSelect(all[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, all.length]);

  return (
    <div
      data-testid="ops-page"
      className="absolute inset-0 z-20 bg-bg-0 flex font-mono overflow-hidden"
    >
      {/* LEFT — the ops tree. */}
      <div
        data-testid="ops-tree"
        className="w-[260px] shrink-0 h-full overflow-y-auto bg-bg-1 border-r border-border-1 py-1"
      >
        <div className="px-2 py-1 text-[11px] text-text-2 border-b border-border-1 flex items-center gap-2">
          <span className="text-accent">⚒</span>
          <span className="text-text-1">ops</span>
          <span className="text-text-3">· internal</span>
        </div>
        <TriggerLegend />
        <OpGroup label="running" ops={running} selectedId={selectedId} onSelect={onSelect} />
        <OpGroup label="queue" ops={queue} selectedId={selectedId} onSelect={onSelect} />
        <OpGroup label="recent" ops={recent} selectedId={selectedId} onSelect={onSelect} />
      </div>

      {/* MIDDLE — the watch-terminal layer (always mounted, behind the placeholder).
          The placeholder is shown ON TOP only when the selected op is sessionless. */}
      <div className="flex-1 min-w-0 h-full relative bg-bg-terminal" data-testid="ops-watch">
        {watchLayer}
        {(!selected || !selected.sessionId) && (
          <div
            data-testid="ops-watch-placeholder"
            className="absolute inset-0 grid place-items-center p-6 bg-bg-terminal"
          >
            {selected ? (
              <div className="max-w-md w-full text-xs">
                {/* A sessionless op: a mechanical op (runs instantly, no PTY) OR a
                    semantic op still queued behind a scope lock (PTY not yet spawned).
                    Either way there is no live terminal to attach — show the log. */}
                <p className="text-text-3 mb-3"># no live terminal — see log ↓</p>
                <div className="border border-border-1 rounded-sm bg-bg-1 max-h-[50vh] overflow-y-auto">
                  {selected.log && selected.log.length > 0 ? (
                    selected.log.map((l, i) => (
                      <div key={i} className="px-3 py-0.5 text-text-2 border-b border-border-1 last:border-b-0">
                        <span className="text-text-3 mr-2">{fmtTime(l.at)}</span>
                        {l.line}
                      </div>
                    ))
                  ) : (
                    <div className="px-3 py-2 text-text-3 italic">no log output</div>
                  )}
                </div>
              </div>
            ) : (
              <div className="text-center px-6">
                <p className="text-text-2 text-xs"># no op selected</p>
                <p className="text-text-3 text-[11px] mt-1">Ops are background maintenance jobs (summarize, consolidate, rebuild-graph). Pick one from the list to watch it, or trigger one from a session.</p>
              </div>
            )}
          </div>
        )}
      </div>

      {/* RIGHT — the slim op-info panel. */}
      <aside
        data-testid="ops-info"
        className="w-[300px] shrink-0 h-full overflow-y-auto bg-bg-1 border-l border-border-1"
      >
        {selected ? (
          <OpInfo op={selected} onRetry={onRetry} />
        ) : (
          <div className="p-3 text-xs text-text-3"># no op selected</div>
        )}
      </aside>
    </div>
  );
}

// --- the op-info panel body --------------------------------------------------
function OpInfo({ op, onRetry }: { op: OpRecord; onRetry: (id: string) => void }) {
  const tone = STATE_TONE[op.state];
  return (
    <div className="flex flex-col h-full min-h-0" data-testid="ops-info-body">
      <div className="px-3 py-2 border-b border-border-1 flex items-center gap-2">
        <StatusDot state={op.state} />
        <span className="text-text-1 text-xs truncate flex-1 min-w-0" title={op.name}>{op.name}</span>
      </div>

      <div className="py-1 border-b border-border-1">
        <InfoRow k="type">{op.name}</InfoRow>
        <InfoRow k="state">
          <span data-testid="ops-info-state" className={TONE_TEXT[tone]}>
            {STATE_GLYPH[op.state]} {op.state}
          </span>
        </InfoRow>
        <InfoRow k="scope lock">
          {/* The held scopeKeys — the per-scope lock the orchestrator serializes on. */}
          <span data-testid="ops-info-scope" className="block">
            {op.scopeKeys && op.scopeKeys.length
              ? op.scopeKeys.map((k) => (
                <span key={k} className="inline-block mr-1 mb-1 px-1 border border-border-2 rounded-sm text-text-2">
                  {k}
                </span>
              ))
              : <span className="text-text-3">global</span>}
          </span>
        </InfoRow>
        <InfoRow k="triggered">
          <span className="inline-flex items-center gap-2">
            <TriggerBadge triggeredBy={op.triggeredBy} />
            <span className="text-text-3">{op.triggeredBy}</span>
          </span>
        </InfoRow>
        {op.reason && (
          <InfoRow k="fired because">
            <span data-testid="ops-info-reason" className="text-text-2 italic">{op.reason}</span>
          </InfoRow>
        )}
        <InfoRow k="created">{fmtTime(op.createdAt)}</InfoRow>
        <InfoRow k="started">{fmtTime(op.startedAt)}</InfoRow>
        {op.retries > 0 && <InfoRow k="retries">{op.retries}</InfoRow>}
        {op.sessionId && <InfoRow k="session"><span className="text-text-3 truncate inline-block max-w-full">{op.sessionId}</span></InfoRow>}
      </div>

      {/* Error (failed/needs-you ops). */}
      {op.error && (
        <div className="px-3 py-2 border-b border-border-1" data-testid="ops-info-error">
          <p className="text-[11px] text-text-3 mb-1"># error</p>
          <p className="text-xs text-err break-words">{op.error}</p>
        </div>
      )}

      {/* Retry — only for needs-you/failed. 1px-bordered, accent on hover (no fill). */}
      {isRetryable(op.state) && (
        <div className="px-3 py-2 border-b border-border-1">
          <button
            type="button"
            data-testid="ops-retry"
            onClick={() => onRetry(op.id)}
            className={
              'w-full px-2 py-1.5 rounded-sm border border-border-2 text-text-1 text-xs ' +
              'hover:border-accent hover:text-accent transition-colors'
            }
          >
            ↺ rerun
          </button>
        </div>
      )}

      {/* The op log stream. */}
      <div className="flex-1 min-h-0 flex flex-col" data-testid="ops-info-log">
        <p className="px-3 py-1 text-[11px] text-text-3 select-none"># log</p>
        <div className="flex-1 min-h-0 overflow-y-auto px-3 pb-3 text-[11px] leading-relaxed">
          {op.log && op.log.length > 0 ? (
            op.log.map((l, i) => (
              <div key={i} className="text-text-2 py-px break-words">
                <span className="text-text-3 mr-2">{fmtTime(l.at)}</span>
                {l.line}
              </div>
            ))
          ) : (
            <p className="text-text-3 italic">no log output yet</p>
          )}
        </div>
      </div>
    </div>
  );
}

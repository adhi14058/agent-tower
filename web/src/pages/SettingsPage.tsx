// The Settings page (Theme 4a, #13) — a category nav + a knob list, backed by
// GET/PATCH /api/settings. The Rail gear opens it as the `settings` global view.
//
// HONESTY (Step 3b): only knobs whose value is actually read by a consumer carry
// `wired:true` and render an interactive control; the rest render a disabled `soon`
// badge so a saved-but-inert toggle never looks functional. Wired today:
//   - perTurnCapture: lib/vault/context.js gates the SessionStart preamble on it (this plan).
//   - selfAwareness:  lib/vault/context.js gates the §7b self-awareness primer on it.
//   - aiAutoRename:   rendered interactive so the page can flip it; its real consumer
//                     (the first-Stop auto-rename in server/registry.ts) is a follow-on
//                     and currently ungated — saved-but-inert until then.
// Restart (`restart:true`) knobs are persisted and take effect next spawn/boot.
import { useEffect, useState } from 'react';
import Modal from '../components/Modal';
import { applyTheme, applyReduceTransparency } from '../lib/theme';

type Settings = Record<string, any>;
interface Knob { key: string; label: string; type: 'bool' | 'number' | 'text' | 'select'; opts?: string[]; restart?: boolean; wired?: boolean }
const CATEGORIES: { title: string; keys: Knob[] }[] = [
  { title: 'General', keys: [
    { key: 'cmd', label: 'Default command (CMD)', type: 'text', restart: true },
    { key: 'autoTrackAddedDirs', label: 'Auto-track added dirs as projects', type: 'bool' },
    { key: 'aiAutoRename', label: 'AI auto-rename sessions', type: 'bool', wired: true },
  ] },
  { title: 'Layout', keys: [
    // §5b rail hover-expand — all three govern the rail behavior (read in Rail.tsx).
    { key: 'railHoverExpand', label: 'Rail expand on hover', type: 'bool', wired: true },
    { key: 'railHoverDelayMs', label: 'Rail hover-intent delay (ms)', type: 'number', wired: true },
    { key: 'railExpandPinned', label: 'Keep rail expanded (pinned)', type: 'bool', wired: true },
    // §5f session-page layout knobs (read by P12's terminal⇄panel layout).
    { key: 'minTerminalCols', label: 'Minimum terminal columns', type: 'number', wired: true },
    { key: 'panelOverlayPastMin', label: 'Panel overlays terminal past min width', type: 'bool', wired: true },
  ] },
  { title: 'Memory', keys: [
    { key: 'perTurnCapture', label: 'Per-turn capture', type: 'bool', wired: true },
    { key: 'selfAwareness', label: 'Inject a short self-awareness primer at session start', type: 'bool', wired: true },
    { key: 'crossProjectSharing', label: 'Cross-project sharing (default)', type: 'bool' },
    { key: 'consolidateThreshold', label: 'Consolidate threshold', type: 'number' },
    { key: 'nightlyConsolidate', label: 'Nightly consolidate', type: 'bool' },
  ] },
  { title: 'Ops', keys: [
    { key: 'opsCap', label: 'Concurrency cap', type: 'number', restart: true },
    { key: 'failedOpsToNeedsYou', label: 'Failed ops -> needs-you', type: 'bool' },
    { key: 'nightlyRebuildGraph', label: 'Nightly rebuild-graph', type: 'bool' },
  ] },
  { title: 'Artifacts', keys: [
    { key: 'thumbnails', label: 'Thumbnails', type: 'bool' },
    { key: 'liveServer', label: 'Live-server detect + proxy', type: 'bool' },
    { key: 'newArtifactAutoOpen', label: 'New-artifact auto-open', type: 'select', opts: ['pill', 'inline', 'main'] },
  ] },
  { title: 'Appearance', keys: [
    // §6a — Aurora Solid (default) + Slate Pro (the calm alternate). Selecting re-points
    // data-theme on <html>; adding a theme later = author a token set in tokens.css.
    { key: 'theme', label: 'Theme', type: 'select', opts: ['aurora-solid', 'slate-pro'], wired: true },
    // §6e guardrail — force every floating layer opaque (drop glass/blur) for accessibility/perf.
    { key: 'reduceTransparency', label: 'Reduce transparency (opaque overlays)', type: 'bool', wired: true },
    { key: 'terminalFontSize', label: 'Terminal font size', type: 'number' },
    { key: 'density', label: 'Density', type: 'select', opts: ['comfortable', 'compact'] },
  ] },
];

// The two danger-zone actions (spec §8c). Each HARD-deletes (the explicit inv-9 exception),
// so each is gated behind a type-to-confirm modal: the user must type `phrase` EXACTLY before
// the destructive button enables. `confirmWord` is the noun echoed in the button label.
interface DangerAction {
  key: 'delete-sessions' | 'clear-vault';
  label: string;
  blurb: string;
  phrase: string;
  button: string;
  method: 'DELETE' | 'POST';
  path: string;
}
const DANGER_ACTIONS: DangerAction[] = [
  {
    key: 'delete-sessions',
    label: 'Delete all sessions',
    blurb: 'Permanently removes every session (live and dormant). Running terminals are killed and their session folders are erased from the vault. This cannot be undone.',
    phrase: 'delete all sessions',
    button: 'Delete all sessions',
    method: 'DELETE',
    path: '/api/sessions',
  },
  {
    key: 'clear-vault',
    label: 'Clear entire vault (fresh start)',
    blurb: 'Wipes the entire vault to empty — every session, feature, memory note, preference, and artifact is permanently deleted. App configuration (settings) is preserved. This cannot be undone.',
    phrase: 'clear the vault',
    button: 'Clear the vault',
    method: 'POST',
    path: '/api/vault/clear',
  },
];

// Self-contained type-to-confirm modal (uses the shared <Modal> shell). The confirm button
// stays disabled until the typed phrase matches exactly; on success it reports back via
// onDone (the page shows a transient success line — the app has no global toast).
function ConfirmModal({ action, onClose, onDone }: { action: DangerAction; onClose: () => void; onDone: (msg: string) => void }) {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const matches = typed.trim() === action.phrase;
  const run = async () => {
    if (!matches || busy) return;
    setBusy(true); setError(null);
    try {
      const r = await fetch(action.path, { method: action.method });
      const body = await r.json().catch(() => ({} as any));
      if (!r.ok) throw new Error(body.error || `HTTP ${r.status}`);  // prefer the server's message
      // the server broadcasts {type:'tree'}, so the tree refreshes on its own
      onDone(action.key === 'delete-sessions'
        ? `Deleted ${body.deleted ?? 'all'} session${body.deleted === 1 ? '' : 's'}.`
        : 'Vault cleared — fresh start.');
      onClose();
    } catch (e) {
      setError(`Failed: ${(e as Error).message}`);
      setBusy(false);
    }
  };
  return (
    <Modal title={action.label} onCancel={onClose} testid="danger-confirm">
      <p className="text-text-2 whitespace-pre-wrap">{action.blurb}</p>
      <p className="mt-3 text-text-3">
        Type <code className="text-err font-mono px-1 bg-bg-0 rounded-sm">{action.phrase}</code> to confirm.
      </p>
      <form onSubmit={(e) => { e.preventDefault(); run(); }}>
        <input
          autoFocus value={typed} onChange={(e) => setTyped(e.target.value)}
          placeholder={action.phrase} data-testid="danger-confirm-input"
          className="mt-2 w-full bg-bg-0 text-text-1 px-2 py-1 rounded-sm border border-border-2 focus:border-err outline-none font-mono"
        />
        {error && <p className="mt-2 text-err text-xs" data-testid="danger-confirm-error">{error}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" data-testid="danger-confirm-cancel"
            className="px-3 py-1 rounded-sm border border-border-2 text-text-2 hover:border-accent hover:text-text-1 font-mono text-xs"
            onClick={onClose}>Cancel</button>
          <button type="submit" data-testid="danger-confirm-ok" disabled={!matches || busy}
            className={'px-3 py-1 rounded-sm border font-mono text-xs ' + (matches && !busy
              ? 'border-err text-err hover:bg-err hover:text-bg-0'
              : 'border-border-1 text-text-3 cursor-not-allowed opacity-60')}>
            {busy ? '…' : action.button}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function DangerZone() {
  const [open, setOpen] = useState<DangerAction | null>(null);
  const [done, setDone] = useState<string | null>(null);
  return (
    <div data-testid="danger-zone">
      <h2 className="font-mono text-err text-[11px] uppercase tracking-wide mb-2">Danger Zone</h2>
      <p className="text-text-3 mb-4">These actions permanently delete data and cannot be undone.</p>
      {done && (
        <p data-testid="danger-done" className="mb-3 text-ok font-mono text-[11px] border border-ok/40 bg-ok/5 rounded-sm px-3 py-1.5">✓ {done}</p>
      )}
      <div className="space-y-3">
        {DANGER_ACTIONS.map((a) => (
          <div key={a.key} data-testid={`danger-${a.key}`}
            className="flex items-center justify-between gap-4 p-3 rounded-sm border border-err/40 bg-err/5">
            <div className="min-w-0">
              <div className="text-text-1 font-mono">{a.label}</div>
              <div className="text-text-3 text-[11px] mt-0.5">{a.blurb}</div>
            </div>
            <button type="button" data-testid={`danger-${a.key}-btn`} onClick={() => { setDone(null); setOpen(a); }}
              className="shrink-0 px-3 py-1.5 rounded-sm border border-err text-err font-mono hover:bg-err hover:text-bg-0 transition-colors">
              {a.button}
            </button>
          </div>
        ))}
      </div>
      {open && <ConfirmModal action={open} onClose={() => setOpen(null)} onDone={setDone} />}
    </div>
  );
}

export default function SettingsPage() {
  const [s, setS] = useState<Settings | null>(null);
  const [cat, setCat] = useState(0);
  useEffect(() => { fetch('/api/settings').then((r) => r.json()).then(setS).catch(() => {}); }, []);
  const save = (key: string, value: any) => {
    setS((prev) => ({ ...(prev || {}), [key]: value }));
    // §6a/§6e — apply theme changes to <html> IMMEDIATELY so the switch is instant (don't
    // wait for the PATCH round-trip / the `tower:settings` refetch). The PATCH still persists
    // it server-side, and App's load() re-applies on the broadcast (idempotent).
    if (key === 'theme') applyTheme(value);
    if (key === 'reduceTransparency') applyReduceTransparency(value);
    fetch('/api/settings', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ [key]: value }) })
      // Notify live consumers (App refetches /api/settings → the Rail's hover delay/pin etc.
      // update without a page reload).
      .then(() => window.dispatchEvent(new CustomEvent('tower:settings')))
      .catch(() => {});
  };
  if (!s) return <div className="p-4 font-mono text-text-3 text-xs"># loading settings...</div>;
  const DANGER_CAT = CATEGORIES.length;       // the Danger Zone occupies the slot past the knob categories
  const c = CATEGORIES[cat];
  const control = (k: Knob) => {
    if (!k.wired) return <span data-testid={`knob-${k.key}-soon`} className="font-mono text-text-3 text-[10px] opacity-70" title="Not wired to a consumer yet">soon</span>;
    if (k.type === 'bool') {
      return (
        <button type="button" data-testid={`knob-${k.key}`} onClick={() => save(k.key, !s[k.key])}
          className={'font-mono ' + (s[k.key] ? 'text-ok' : 'text-text-3')}>{s[k.key] ? '● ON' : '○ OFF'}</button>
      );
    }
    if (k.type === 'number') {
      return (
        <input data-testid={`knob-${k.key}`} type="number" value={s[k.key]} onChange={(e) => save(k.key, Number(e.target.value))}
          className="w-20 bg-bg-1 border border-border-2 rounded-sm px-1 text-text-1" />
      );
    }
    if (k.type === 'text') {
      return (
        <input data-testid={`knob-${k.key}`} value={s[k.key]} onChange={(e) => save(k.key, e.target.value)}
          className="w-56 bg-bg-1 border border-border-2 rounded-sm px-1 text-text-1" />
      );
    }
    return (
      <select data-testid={`knob-${k.key}`} value={s[k.key]} onChange={(e) => save(k.key, e.target.value)}
        className="bg-bg-1 border border-border-2 rounded-sm px-1 text-text-1">{k.opts!.map((o) => <option key={o} value={o}>{o}</option>)}</select>
    );
  };
  return (
    <div data-testid="settings-page" className="h-full flex bg-bg-0 text-xs">
      <div className="w-48 shrink-0 border-r border-border-1 py-2">
        {CATEGORIES.map((g, i) => (
          <button key={g.title} type="button" onClick={() => setCat(i)}
            className={'w-full text-left px-3 py-1.5 font-mono ' + (i === cat ? 'bg-bg-2 text-text-1' : 'text-text-2 hover:text-text-1')}>{g.title}</button>
        ))}
        <button type="button" data-testid="settings-cat-danger" onClick={() => setCat(DANGER_CAT)}
          className={'w-full text-left px-3 py-1.5 mt-1 font-mono border-t border-border-1 ' + (cat === DANGER_CAT ? 'bg-bg-2 text-err' : 'text-err/80 hover:text-err')}>Danger Zone</button>
      </div>
      <div className="flex-1 overflow-auto p-4 space-y-2">
        {cat === DANGER_CAT ? <DangerZone /> : (
          <>
            <h2 className="font-mono text-accent text-[11px] uppercase tracking-wide mb-2">{c.title}</h2>
            {c.keys.map((k) => (
              <div key={k.key} className="flex items-center justify-between py-1 border-b border-border-1/40">
                <span className="text-text-2">{k.label}{k.restart && <span className="text-warn ml-1" title="needs restart">{'⟳'}</span>}</span>
                {control(k)}
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}

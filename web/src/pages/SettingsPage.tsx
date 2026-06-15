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

type Settings = Record<string, any>;
interface Knob { key: string; label: string; type: 'bool' | 'number' | 'text' | 'select'; opts?: string[]; restart?: boolean; wired?: boolean }
const CATEGORIES: { title: string; keys: Knob[] }[] = [
  { title: 'General', keys: [
    { key: 'cmd', label: 'Default command (CMD)', type: 'text', restart: true },
    { key: 'autoTrackAddedDirs', label: 'Auto-track added dirs as projects', type: 'bool' },
    { key: 'aiAutoRename', label: 'AI auto-rename sessions', type: 'bool', wired: true },
    { key: 'railHoverExpand', label: 'Rail expand on hover', type: 'bool', wired: true },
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
    { key: 'theme', label: 'Theme', type: 'select', opts: ['slate-dark'] },
    { key: 'terminalFontSize', label: 'Terminal font size', type: 'number' },
    { key: 'density', label: 'Density', type: 'select', opts: ['comfortable', 'compact'] },
  ] },
];

export default function SettingsPage() {
  const [s, setS] = useState<Settings | null>(null);
  const [cat, setCat] = useState(0);
  useEffect(() => { fetch('/api/settings').then((r) => r.json()).then(setS).catch(() => {}); }, []);
  const save = (key: string, value: any) => {
    setS((prev) => ({ ...(prev || {}), [key]: value }));
    fetch('/api/settings', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ [key]: value }) }).catch(() => {});
  };
  if (!s) return <div className="p-4 font-mono text-text-3 text-xs"># loading settings...</div>;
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
      </div>
      <div className="flex-1 overflow-auto p-4 space-y-2">
        <h2 className="font-mono text-accent text-[11px] uppercase tracking-wide mb-2">{c.title}</h2>
        {c.keys.map((k) => (
          <div key={k.key} className="flex items-center justify-between py-1 border-b border-border-1/40">
            <span className="text-text-2">{k.label}{k.restart && <span className="text-warn ml-1" title="needs restart">{'⟳'}</span>}</span>
            {control(k)}
          </div>
        ))}
      </div>
    </div>
  );
}

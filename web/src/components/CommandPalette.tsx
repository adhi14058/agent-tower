// ⌘K command palette — the at-scale feature/project/session switcher. Fuzzy filter
// over features, projects, and open sessions; full keyboard nav (↑/↓, Enter, Esc)
// with an ARIA combobox/listbox pattern. Selecting a feature shows it; a project
// opens the Projects detail; a session activates it (and selects its feature).
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Artifact, Feature, ProjectSummary, SessionSummary } from '../types';

// Tiny subsequence fuzzy match + score (lower = better; Infinity = no match). A perfectly
// adjacent match can legitimately score as low as -(needle.length-1), so -1 is a REAL score
// (e.g. "chart" vs "🔗 chart") — using it as the no-match sentinel would wrongly drop that
// item. Infinity is unreachable by a real score, so no-match sorts worst, never collides.
function fuzzyScore(needle: string, hay: string): number {
  const n = needle.toLowerCase();
  const h = hay.toLowerCase();
  if (!n) return 0;
  let hi = 0, score = 0, lastHit = -1;
  for (let ni = 0; ni < n.length; ni++) {
    const c = n[ni];
    const found = h.indexOf(c, hi);
    if (found === -1) return Infinity;
    score += found - hi;                       // gaps cost
    if (lastHit !== -1 && found === lastHit + 1) score -= 1; // reward adjacency
    lastHit = found;
    hi = found + 1;
  }
  return score;
}

type PaletteItem =
  | { kind: 'feature'; id: string; title: string; sub: string; payload: Feature }
  | { kind: 'session'; id: string; title: string; sub: string; payload: SessionSummary }
  | { kind: 'project'; id: string; title: string; sub: string; payload: ProjectSummary }
  | { kind: 'artifact'; id: string; title: string; sub: string; payload: Artifact };

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  features: Feature[];
  sessions: SessionSummary[];
  projects: ProjectSummary[];
  artifacts: Artifact[];
  onActivateSession: (id: string) => void;
  onOpenProject: (p: ProjectSummary) => void;
  onOpenFeature: (fid: string) => void;
  // Sharing (#18): "link artifact" — reference an artifact into the active session.
  onLinkArtifact: (a: Artifact) => void;
}

export default function CommandPalette({
  open, onClose, features, sessions, projects, artifacts, onActivateSession, onOpenProject, onOpenFeature, onLinkArtifact,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const items = useMemo<PaletteItem[]>(() => {
    const featName = new Map(features.map((f) => [f.id, f.name]));
    const base: PaletteItem[] = [
      ...features.map((f): PaletteItem => ({ kind: 'feature', id: `feat:${f.id}`, title: f.name, sub: `spans ${f.projects.length} repo${f.projects.length === 1 ? '' : 's'}`, payload: f })),
      ...sessions.map((s): PaletteItem => ({ kind: 'session', id: s.id, title: s.name || s.label, sub: `${featName.get(s.feature) ?? s.feature} ▸ ${s.projectName || s.project}`, payload: s })),
      ...projects.map((p): PaletteItem => ({ kind: 'project', id: `proj:${p.path}`, title: p.name, sub: p.path, payload: p })),
      ...artifacts.map((a): PaletteItem => ({ kind: 'artifact', id: `art:${a.id}`, title: `🔗 ${a.title || a.slug}`, sub: 'link into the active session', payload: a })),
    ];
    if (!query) return base;
    return base
      .map((it) => ({ it, score: Math.min(...[it.title, it.sub].map((t) => fuzzyScore(query, t))) }))
      .filter((x) => x.score !== Infinity)
      .sort((a, b) => a.score - b.score)
      .map((x) => x.it);
  }, [query, features, sessions, projects, artifacts]);

  useEffect(() => { if (open) { setQuery(''); setCursor(0); setTimeout(() => inputRef.current?.focus(), 0); } }, [open]);
  useEffect(() => { setCursor(0); }, [query]);

  if (!open) return null;

  const choose = (it: PaletteItem | undefined) => {
    if (!it) return;
    if (it.kind === 'session') onActivateSession(it.payload.id);
    else if (it.kind === 'feature') onOpenFeature(it.payload.id);
    else if (it.kind === 'artifact') onLinkArtifact(it.payload);
    else onOpenProject(it.payload);
    onClose();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') { onClose(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setCursor((c) => Math.min(c + 1, items.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setCursor((c) => Math.max(c - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(items[cursor]); }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center" data-testid="command-palette">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} aria-hidden />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="relative mt-24 w-[520px] max-w-[calc(100vw-32px)] max-h-[60vh] flex flex-col rounded-md border border-border-2 bg-bg-1 shadow-2xl overflow-hidden font-mono"
      >
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
          role="combobox"
          aria-expanded="true"
          aria-controls="cmdk-list"
          aria-autocomplete="list"
          aria-activedescendant={items[cursor] ? `cmdk-opt-${items[cursor].id}` : undefined}
          placeholder="Jump to feature, project, or session…"
          data-testid="command-palette-input"
          className="bg-bg-0 text-text-1 placeholder:text-text-3 px-3 py-2.5 text-sm border-b border-border-1 outline-none"
        />
        <ul id="cmdk-list" role="listbox" ref={listRef} className="overflow-y-auto py-1">
          {items.length === 0 && (
            <li className="px-3 py-2 text-text-3 text-xs"># no matches</li>
          )}
          {items.map((it, i) => {
            const sel = i === cursor;
            return (
              <li
                key={it.id}
                id={`cmdk-opt-${it.id}`}
                role="option"
                aria-selected={sel}
                data-testid="cmdk-item"
                data-kind={it.kind}
                onMouseEnter={() => setCursor(i)}
                onClick={() => choose(it)}
                className={'px-3 py-1.5 cursor-pointer flex items-baseline gap-2 ' + (sel ? 'bg-bg-2' : '')}
              >
                <span className="text-[10px] text-text-3 uppercase w-12 shrink-0">{it.kind}</span>
                <span className="text-text-1 text-xs truncate">{it.title}</span>
                <span className="text-text-3 text-[10px] truncate ml-auto">{it.sub}</span>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

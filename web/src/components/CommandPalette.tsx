// ⌘K command palette + the top-bar search pill (v6 §5d) — ONE fuzzy search over EVERYTHING.
// Both surfaces open this palette, which queries `GET /api/search?q=` (debounced) and shows
// ranked, type-tagged results across features · sessions · projects · artifacts · note bodies.
// Routing on select: open feature / activate session / open project / open the artifact
// drawer / open the note in the Vault. Full keyboard nav (↑/↓, Enter, Esc) with an ARIA
// combobox/listbox pattern.
//
// Empty-query state: the server returns [] for an empty needle, so we render a local entity
// list (features + open sessions + projects) as the "jump to" default — instant, no round-trip
// — and switch to the server index the moment the user types.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Feature, ProjectSummary, SessionSummary } from '../types';

// One server-search result (lib/search.js#search). `route` is the type-tagged destination.
type SearchRoute =
  | { kind: 'feature'; fid: string }
  | { kind: 'session'; id: string }
  | { kind: 'project'; pseg: string }
  | { kind: 'artifact'; id: string }
  | { kind: 'note'; path: string };
interface SearchResult {
  type: 'feature' | 'session' | 'project' | 'artifact' | 'note';
  id: string;
  title: string;
  snippet: string;
  route: SearchRoute;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  features: Feature[];
  sessions: SessionSummary[];
  projects: ProjectSummary[];
  onActivateSession: (id: string) => void;
  onOpenProjectPseg: (pseg: string) => void;
  onOpenFeature: (fid: string) => void;
  onOpenArtifact: (id: string) => void;
  onOpenNote: (relPath: string) => void;
}

export default function CommandPalette({
  open, onClose, features, sessions, projects,
  onActivateSession, onOpenProjectPseg, onOpenFeature, onOpenArtifact, onOpenNote,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  // Local entity list for the EMPTY-query default (no server round-trip). Names resolve fids
  // → feature names for sessions, mirroring the old palette's "jump to" experience.
  const localDefault = useMemo<SearchResult[]>(() => {
    const featName = new Map(features.map((f) => [f.id, f.name]));
    return [
      ...features.filter((f) => !f.archived).map((f): SearchResult => ({
        type: 'feature', id: f.id, title: f.name,
        snippet: `feature · ${f.projects.length} repo${f.projects.length === 1 ? '' : 's'}`,
        route: { kind: 'feature', fid: f.id },
      })),
      ...sessions.filter((s) => !s.reserved).map((s): SearchResult => ({
        type: 'session', id: s.id, title: s.name || s.label,
        snippet: `${featName.get(s.feature) ?? s.feature} ▸ ${s.projectName || s.project}`,
        route: { kind: 'session', id: s.id },
      })),
      ...projects.map((p): SearchResult => ({
        type: 'project', id: p.path, title: p.name, snippet: p.path,
        route: { kind: 'project', pseg: '' }, // pseg resolved at select via path → handled below
      })),
    ];
  }, [features, sessions, projects]);

  // Empty/whitespace query → the local entity default (no network). Kept SEPARATE from the
  // server fetch below so a live `localDefault` change (App re-creates the arrays on every WS
  // status/tree frame) only refreshes the default list — it must NOT re-fire the debounced
  // server search for a typed query (that would be needless network churn + a loading flicker).
  useEffect(() => {
    if (!open || query.trim()) return;
    setResults(localDefault);
    setLoading(false);
  }, [query, open, localDefault]);

  // Debounced server search for a typed query (≥1 char). Keyed ONLY on [query, open] so it
  // fires once per keystroke. The in-flight request is superseded by the next keystroke via a
  // cancellation flag so a slow response never overwrites a newer one.
  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    if (!q) return; // the local-default effect owns the empty-query state
    let cancelled = false;
    setLoading(true);
    const t = setTimeout(() => {
      fetch(`/api/search?q=${encodeURIComponent(q)}`)
        .then((r) => (r.ok ? r.json() : { results: [] }))
        .then((d) => { if (!cancelled) { setResults(Array.isArray(d.results) ? d.results : []); setLoading(false); } })
        .catch(() => { if (!cancelled) { setResults([]); setLoading(false); } });
    }, 140);
    return () => { cancelled = true; clearTimeout(t); };
  }, [query, open]);

  useEffect(() => { if (open) { setQuery(''); setCursor(0); setTimeout(() => inputRef.current?.focus(), 0); } }, [open]);
  useEffect(() => { setCursor(0); }, [results]);

  if (!open) return null;

  // Resolve a project result to its pseg. The server route already carries a pseg; the
  // local-default project rows carry the path (pseg:'') so we find the matching project.
  const choose = (it: SearchResult | undefined) => {
    if (!it) return;
    switch (it.route.kind) {
      case 'session': onActivateSession(it.route.id); break;
      case 'feature': onOpenFeature(it.route.fid); break;
      case 'artifact': onOpenArtifact(it.route.id); break;
      case 'note': onOpenNote(it.route.path); break;
      case 'project': onOpenProjectPseg(it.route.pseg || it.id); break;
      default: break;
    }
    onClose();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') { onClose(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setCursor((c) => Math.min(c + 1, results.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setCursor((c) => Math.max(c - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(results[cursor]); }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center" data-testid="command-palette">
      <div className="glass-scrim absolute inset-0" onClick={onClose} aria-hidden />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Search"
        className="glass-overlay animate-modalIn relative mt-24 w-[560px] max-w-[calc(100vw-32px)] max-h-[60vh] flex flex-col rounded-md border border-border-hairline shadow-overlay overflow-hidden font-mono"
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
          aria-activedescendant={results[cursor] ? `cmdk-opt-${cursor}` : undefined}
          placeholder="Search features, sessions, projects, artifacts, notes…"
          data-testid="command-palette-input"
          className="bg-bg-0 text-text-1 placeholder:text-text-3 px-3 py-2.5 text-sm border-b border-border-1 outline-none"
        />
        <ul id="cmdk-list" role="listbox" ref={listRef} className="overflow-y-auto py-1">
          {loading && results.length === 0 && (
            <li className="px-3 py-2 text-text-3 text-xs"># searching…</li>
          )}
          {!loading && results.length === 0 && (
            <li className="px-3 py-2 text-text-3 text-xs"># no matches</li>
          )}
          {results.map((it, i) => {
            const sel = i === cursor;
            return (
              <li
                key={`${it.type}:${it.id}`}
                id={`cmdk-opt-${i}`}
                role="option"
                aria-selected={sel}
                data-testid="cmdk-item"
                data-kind={it.type}
                onMouseEnter={() => setCursor(i)}
                onClick={() => choose(it)}
                className={'px-3 py-1.5 cursor-pointer flex items-baseline gap-2 ' + (sel ? 'bg-bg-2' : '')}
              >
                <span className="text-[10px] text-text-3 uppercase w-12 shrink-0">{it.type}</span>
                <span className="text-text-1 text-xs truncate">{it.title}</span>
                <span className="text-text-3 text-[10px] truncate ml-auto">{it.snippet}</span>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

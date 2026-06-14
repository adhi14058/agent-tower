// Global Artifact Gallery (Plan 4 §5, spec §10.1). A facet sidebar + a thumbnail grid of
// EVERY artifact across every session, backed by GET /api/artifacts (the gallery feed).
// Facets (with counts): type · feature · project · session · tag (the spec's four §8/§10
// facets + type from §10.1 — all five, not silently dropping session/tag). Title search +
// recency sort. Clicking a thumbnail opens the shared overlay drawer (the same
// <ArtifactViewer> reused everywhere) via the artifactDrawer bus. A missing thumbnail
// degrades to a type-badge card (spec §17). All text is rendered as React text nodes
// (escaped) — never innerHTML (spec §16).
import { useEffect, useMemo, useState } from 'react';
import type { Artifact, Feature, ProjectSummary, SessionSummary } from '../types';
import { artifactThumbSrc } from '../components/ArtifactViewer';
import { openArtifactDrawer } from '../lib/artifactDrawer';

type FacetGroup = 'type' | 'feature' | 'project' | 'session' | 'tag';
type Filters = Partial<Record<FacetGroup, string>>;

function psegFromPath(p: string): string {
  const base = p.replace(/[/\\]+$/, '').split(/[/\\]/).pop() || p;
  return base.replace(/[/\\]/g, '-').replace(/\.{2,}/g, '.').trim() || 'unknown';
}

// Display key for the card (React key + testid). Pinned to session/slug (stable, unique,
// and survives sharing) — NOT a.key, which is now the artifact id (v2 store scan).
const keyOf = (a: Artifact) => `${a.session}/${a.slug}`;

export default function GalleryPage({
  features, projects, sessions,
}: {
  features: Feature[];
  projects: ProjectSummary[];
  sessions: SessionSummary[];
}) {
  const [artifacts, setArtifacts] = useState<Artifact[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<Filters>({});
  const [search, setSearch] = useState('');
  const [sortDesc, setSortDesc] = useState(true);
  const [failedThumb, setFailedThumb] = useState<Set<string>>(new Set());

  useEffect(() => {
    let cancelled = false;
    setArtifacts(null); setError(null);
    fetch('/api/artifacts')
      .then(async (r) => { if (!r.ok) throw new Error(`${r.status}`); return r.json(); })
      .then((d: { artifacts: Artifact[] }) => { if (!cancelled) setArtifacts(d.artifacts ?? []); })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : String(e)); });
    return () => { cancelled = true; };
  }, []);

  // name resolvers (fid → feature name; pseg → project name; id → session name)
  const featName = useMemo(() => {
    const m = new Map<string, string>();
    for (const f of features) m.set(f.id, f.name);
    return (fid: string | null) => (fid ? (m.get(fid) ?? fid) : '(unfiled)');
  }, [features]);
  const projName = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of sessions) if (s.project) m.set(s.project, s.projectName || s.project);
    for (const p of projects) { const seg = psegFromPath(p.path); if (!m.has(seg)) m.set(seg, p.name); }
    return (pseg: string | null) => (pseg ? (m.get(pseg) ?? pseg) : '(none)');
  }, [projects, sessions]);
  const sessName = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of sessions) m.set(s.id, s.name || s.label || s.id);
    return (id: string) => m.get(id) ?? id;
  }, [sessions]);

  const all = artifacts ?? [];

  // facet values + counts over the FULL feed (so a count reflects "how many artifacts
  // carry this value"); selecting a value filters the grid.
  const facets = useMemo(() => {
    const mk = (vals: (a: Artifact) => string[]) => {
      const counts = new Map<string, number>();
      for (const a of all) for (const v of vals(a)) counts.set(v, (counts.get(v) ?? 0) + 1);
      return [...counts.entries()].sort((x, y) => x[0].localeCompare(y[0]));
    };
    return {
      type: mk((a) => [a.type ?? 'html']),
      feature: mk((a) => (a.feature ? [a.feature] : [])),
      project: mk((a) => (a.project ? [a.project] : [])),
      session: mk((a) => [a.createdBy]),
      tag: mk((a) => (a.tags ?? [])),
    } as Record<FacetGroup, [string, number][]>;
  }, [all]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const out = all.filter((a) => {
      if (filters.type && (a.type ?? 'html') !== filters.type) return false;
      if (filters.feature && a.feature !== filters.feature) return false;
      if (filters.project && a.project !== filters.project) return false;
      if (filters.session && a.createdBy !== filters.session) return false;
      if (filters.tag && !(a.tags ?? []).includes(filters.tag)) return false;
      if (q && !(a.title || a.slug).toLowerCase().includes(q)) return false;
      return true;
    });
    out.sort((a, b) => {
      const d = (b.created ?? 0) - (a.created ?? 0);
      const ord = sortDesc ? d : -d;
      return ord || keyOf(a).localeCompare(keyOf(b));
    });
    return out;
  }, [all, filters, search, sortDesc]);

  const toggle = (g: FacetGroup, v: string) =>
    setFilters((f) => ({ ...f, [g]: f[g] === v ? undefined : v }));

  const labelFor = (g: FacetGroup, v: string) =>
    g === 'feature' ? featName(v) : g === 'project' ? projName(v) : g === 'session' ? sessName(v) : v;

  const GROUPS: { key: FacetGroup; label: string }[] = [
    { key: 'type', label: 'Type' }, { key: 'feature', label: 'Feature' },
    { key: 'project', label: 'Project' }, { key: 'session', label: 'Session' },
    { key: 'tag', label: 'Tag' },
  ];

  return (
    <div className="h-full w-full flex bg-bg-0 min-w-0" data-testid="gallery-page">
      {/* facet sidebar */}
      <aside className="w-60 shrink-0 h-full overflow-auto border-r border-border-1 p-3" data-testid="gallery-facets">
        <div className="font-mono text-text-3 text-[10px] mb-2"># gallery</div>
        <input
          data-testid="gallery-search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="search title…"
          className="w-full mb-3 px-2 py-1 rounded-sm bg-bg-1 border border-border-2 text-text-1 text-xs font-mono focus:border-accent outline-none"
        />
        <button
          type="button"
          data-testid="gallery-sort"
          data-order={sortDesc ? 'desc' : 'asc'}
          onClick={() => setSortDesc((v) => !v)}
          className="w-full mb-3 px-2 py-1 rounded-sm border border-border-2 text-text-2 text-[11px] font-mono hover:border-accent hover:text-text-1 transition-colors text-left"
        >
          recency: {sortDesc ? 'newest first' : 'oldest first'}
        </button>
        {GROUPS.map((g) => (
          facets[g.key].length > 0 && (
            <div key={g.key} className="mb-3">
              <div className="font-mono text-text-3 text-[10px] uppercase tracking-wide mb-1">{g.label}</div>
              <div className="flex flex-col gap-0.5">
                {facets[g.key].map(([v, n]) => {
                  const active = filters[g.key] === v;
                  return (
                    <button
                      key={v}
                      type="button"
                      data-testid={`gallery-facet-${g.key}-${v}`}
                      data-count={n}
                      data-active={active ? 'true' : 'false'}
                      onClick={() => toggle(g.key, v)}
                      className={'flex items-baseline gap-2 px-2 py-1 rounded-sm border text-[11px] font-mono transition-colors text-left '
                        + (active ? 'border-accent text-text-1 bg-accent-bg' : 'border-transparent text-text-2 hover:border-border-2 hover:text-text-1')}
                    >
                      <span className="truncate">{labelFor(g.key, v)}</span>
                      <span className="ml-auto text-text-3 shrink-0">{n}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )
        ))}
      </aside>

      {/* grid */}
      <div className="flex-1 min-w-0 h-full overflow-auto p-4">
        {error && <div className="font-mono text-err text-xs">load failed: {error}</div>}
        {!error && artifacts === null && <div className="font-mono text-text-3 text-xs">loading…</div>}
        {!error && artifacts !== null && all.length === 0 && (
          <div data-testid="gallery-empty" className="h-full grid place-items-center text-center font-mono text-text-3 text-sm">
            <div>
              <div className="text-text-2 mb-1"># no artifacts yet</div>
              <div className="text-[11px]">Artifacts your sessions produce show up here.</div>
            </div>
          </div>
        )}
        {!error && artifacts !== null && all.length > 0 && (
          <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))' }} data-testid="gallery-grid">
            {filtered.map((a) => {
              const k = keyOf(a);
              const showImg = !!a.thumb && !failedThumb.has(k);
              return (
                <button
                  key={k}
                  type="button"
                  data-testid={`gallery-card-${k}`}
                  onClick={() => openArtifactDrawer(a)}
                  className="group text-left rounded border border-border-1 bg-bg-1 overflow-hidden hover:border-accent transition-colors"
                >
                  <div className="aspect-[10/7] bg-white grid place-items-center overflow-hidden" style={{ borderBottom: '2px solid var(--border-2)' }}>
                    {showImg ? (
                      <img
                        data-testid={`gallery-thumb-${k}`}
                        src={artifactThumbSrc(a)}
                        alt={a.title}
                        className="w-full h-full object-cover object-top"
                        onError={() => setFailedThumb((s) => new Set(s).add(k))}
                      />
                    ) : (
                      <div data-testid={`gallery-badge-${k}`} className="font-mono text-text-3 text-xs uppercase tracking-widest">
                        {a.type || 'html'}
                      </div>
                    )}
                  </div>
                  <div className="p-2 min-w-0">
                    <div className="font-mono text-text-1 text-[12px] truncate" title={a.title}>{a.title || a.slug}</div>
                    <div className="font-mono text-text-3 text-[10px] truncate mt-0.5">
                      {featName(a.feature)} · {projName(a.project)}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

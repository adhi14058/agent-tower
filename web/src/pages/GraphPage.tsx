// The ◔ Memory-graph page (Plan 5). A Cytoscape.js + fcose rendering of
// GET /api/graph, with filters, a node inspector, faded superseded nodes, and two
// human-gated sections below the inspector: Conflicts (resolve via POST .../resolve)
// and Proposed preferences (approve/dismiss).
//
// Phosphor discipline: mono, no fills (1px border + accent hover), comment-style
// # labels in --text-3, status colors --ok/--warn/--err only. Community colors key
// off --accent + the --text-* ramp; god nodes are emphasized; superseded nodes are
// FADED (never deleted — invariant 9).
//
// XSS: node labels are LLM/vault-derived. They are drawn to the Cytoscape <canvas>
// (glyphs, never parsed as HTML) and shown in the inspector as React text nodes
// (escaped). We NEVER use dangerouslySetInnerHTML. window.__pwned must stay
// undefined.
//
// NAVIGATION: this app has no URL router — the backend hrefs (/memory#conflicts …)
// are advisory. The Home page's "resolve →" reaches the Conflicts section here by
// switching the view and scrolling to #conflicts (a real DOM anchor), issuing NO
// resolve POST. Resolving only ever happens from an explicit click in this page.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import type {
  Conflict, ConflictChoice, GraphNode, GraphResponse, ProposedPreference,
} from '../types';
import {
  approvePreference, dismissPreference, getConflicts, getGraph,
  getProposedPreferences, rebuildGraph, resolveConflict,
} from '../lib/insightsApi';
import { fcoseOptions, graphElements, graphStylesheet } from '../lib/graphElements';
import Loading from '../components/states/Loading';
import ErrorState from '../components/states/Error';

// Register the fcose layout once at module load (idempotent in practice).
let registered = false;
function ensureFcose() {
  if (registered) return;
  try { cytoscape.use(fcose); } catch { /* already registered */ }
  registered = true;
}

interface Filters {
  godOnly: boolean;
  hideSuperseded: boolean;
  community: string; // '' = all
  minConfidence: number; // 0..1
}

const DEFAULT_FILTERS: Filters = {
  godOnly: false,
  hideSuperseded: false,
  community: '',
  minConfidence: 0,
};

// A bordered ghost button (no fill, accent on hover) — the Phosphor primary action.
function GhostButton({
  children, onClick, disabled, testid, tone = 'default',
}: {
  children: React.ReactNode; onClick: () => void; disabled?: boolean;
  testid?: string; tone?: 'default' | 'warn';
}) {
  const base = 'px-2 py-0.5 rounded-sm border text-xs transition-colors disabled:opacity-40 ';
  const cls = tone === 'warn'
    ? 'border-border-2 text-warn hover:border-warn'
    : 'border-border-2 text-text-1 hover:border-accent hover:text-accent';
  return (
    <button type="button" data-testid={testid} onClick={onClick} disabled={disabled} className={base + cls}>
      {children}
    </button>
  );
}

export default function GraphPage() {
  const [graph, setGraph] = useState<GraphResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<Filters>(DEFAULT_FILTERS);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [rebuilding, setRebuilding] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const cyRef = useRef<cytoscape.Core | null>(null);

  const loadGraph = useCallback(async () => {
    setError(null);
    try {
      setGraph(await getGraph());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadGraph(); }, [loadGraph]);

  // Build / rebuild the Cytoscape instance when the graph data changes.
  useEffect(() => {
    if (!graph || !containerRef.current) return;
    ensureFcose();
    if (typeof window !== 'undefined') window.__graphReady = false;

    const { nodes, edges } = graphElements(graph.nodes, graph.edges);
    const cy = cytoscape({
      container: containerRef.current,
      elements: [...nodes, ...edges],
      style: graphStylesheet(),
      wheelSensitivity: 0.2,
      minZoom: 0.1,
      maxZoom: 3,
    });
    cyRef.current = cy;
    if (typeof window !== 'undefined') window.__cy = cy;

    cy.on('tap', 'node', (evt) => {
      setSelectedId(evt.target.id());
    });
    cy.on('tap', (evt) => {
      if (evt.target === cy) setSelectedId(null); // background tap clears selection
    });

    const layout = cy.layout(fcoseOptions());
    const ready = () => { if (typeof window !== 'undefined') window.__graphReady = true; };
    cy.one('layoutstop', ready);
    layout.run();
    // Empty graphs never emit layoutstop — flip the flag so the test seam settles.
    if (nodes.length === 0) ready();

    return () => { cy.destroy(); cyRef.current = null; };
  }, [graph]);

  // All distinct community values (for the community filter dropdown).
  const communities = useMemo(() => {
    if (!graph) return [];
    const set = new Set<string>();
    for (const n of graph.nodes) if (n.community != null) set.add(String(n.community));
    return [...set].sort();
  }, [graph]);

  // Apply filters by toggling element visibility (NO refetch — client-side only).
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) return;
    cy.batch(() => {
      cy.nodes().forEach((n) => {
        const isGod = Boolean(n.data('isGod'));
        const superseded = Boolean(n.data('superseded'));
        const community = String(n.data('community') ?? '');
        let visible = true;
        if (filters.godOnly && !isGod) visible = false;
        if (filters.hideSuperseded && superseded) visible = false;
        if (filters.community && community !== filters.community) visible = false;
        n.style('display', visible ? 'element' : 'none');
      });
      cy.edges().forEach((e) => {
        const conf = Number(e.data('confidence') ?? 0);
        const endsVisible = e.source().style('display') !== 'none' && e.target().style('display') !== 'none';
        const visible = endsVisible && conf >= filters.minConfidence;
        e.style('display', visible ? 'element' : 'none');
      });
    });
  }, [filters, graph]);

  const onRebuild = useCallback(async () => {
    setRebuilding(true);
    try { await rebuildGraph(); } catch { /* surfaced as op state on the Ops page */ }
    finally { setRebuilding(false); }
  }, []);

  const selectedNode = useMemo(
    () => (graph && selectedId ? graph.nodes.find((n) => n.id === selectedId) ?? null : null),
    [graph, selectedId],
  );
  const neighbors = useMemo(() => {
    if (!graph || !selectedId) return [];
    const out: { id: string; label: string; relation: string | null }[] = [];
    for (const e of graph.edges) {
      if (e.source === selectedId) {
        const t = graph.nodes.find((n) => n.id === e.target);
        if (t) out.push({ id: t.id, label: t.label, relation: e.relation });
      } else if (e.target === selectedId) {
        const s = graph.nodes.find((n) => n.id === e.source);
        if (s) out.push({ id: s.id, label: s.label, relation: e.relation });
      }
    }
    return out;
  }, [graph, selectedId]);

  if (loading) return <PageFrame><Loading label="# loading memory graph" /></PageFrame>;
  if (error && !graph) {
    return <PageFrame><ErrorState label="# memory graph error" message={error} onRetry={() => { setLoading(true); loadGraph(); }} /></PageFrame>;
  }

  const isEmpty = !graph || graph.source === 'empty' || graph.nodes.length === 0;

  return (
    <PageFrame>
      <div className="h-full flex min-h-0">
        {/* LEFT — graph canvas + filters */}
        <div className="flex-1 min-w-0 h-full flex flex-col">
          {/* header / filters */}
          <div className="shrink-0 px-3 py-2 border-b border-border-1 flex flex-wrap items-center gap-3 text-xs">
            <span className="text-text-3"># memory graph</span>
            <span data-testid="graph-source" className="text-text-2">
              source: <span className={graph?.source === 'graphify' ? 'text-ok' : 'text-warn'}>{graph?.source}</span>
            </span>
            {!isEmpty && (
              <>
                <label className="flex items-center gap-1 text-text-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    data-testid="filter-god-only"
                    checked={filters.godOnly}
                    onChange={(e) => setFilters((f) => ({ ...f, godOnly: e.target.checked }))}
                    className="accent-[var(--accent)]"
                  />
                  god only
                </label>
                <label className="flex items-center gap-1 text-text-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    data-testid="filter-hide-superseded"
                    checked={filters.hideSuperseded}
                    onChange={(e) => setFilters((f) => ({ ...f, hideSuperseded: e.target.checked }))}
                    className="accent-[var(--accent)]"
                  />
                  hide superseded
                </label>
                <label className="flex items-center gap-1 text-text-2 select-none">
                  community
                  <select
                    data-testid="filter-community"
                    value={filters.community}
                    onChange={(e) => setFilters((f) => ({ ...f, community: e.target.value }))}
                    className="bg-bg-0 border border-border-1 rounded-sm px-1 py-0.5 text-text-1 focus:outline-none focus:border-border-2"
                  >
                    <option value="">all</option>
                    {communities.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                </label>
                <label className="flex items-center gap-1 text-text-2 select-none">
                  conf ≥ {filters.minConfidence.toFixed(1)}
                  <input
                    type="range"
                    data-testid="filter-min-confidence"
                    min={0}
                    max={1}
                    step={0.1}
                    value={filters.minConfidence}
                    onChange={(e) => setFilters((f) => ({ ...f, minConfidence: Number(e.target.value) }))}
                    className="accent-[var(--accent)]"
                  />
                </label>
                <div className="flex-1" />
                <span className="text-text-3">{graph?.nodes.length} nodes · {graph?.edges.length} edges</span>
              </>
            )}
          </div>

          {/* live-fallback banner */}
          {graph?.source === 'live' && (
            <div
              data-testid="graph-live-banner"
              className="shrink-0 px-3 py-1.5 border-b border-border-1 bg-bg-1 flex items-center gap-3 text-xs text-warn"
            >
              <span># showing live link index — graph build stale or absent</span>
              <GhostButton testid="graph-rebuild" onClick={onRebuild} disabled={rebuilding}>
                {rebuilding ? 'queuing…' : 'rebuild graph →'}
              </GhostButton>
            </div>
          )}

          {/* canvas / empty state */}
          <div className="flex-1 min-h-0 relative bg-bg-0">
            {isEmpty ? (
              <div
                data-testid="graph-empty"
                className="absolute inset-0 flex flex-col items-center justify-center gap-gap font-mono text-center px-6"
              >
                <div className="text-text-3 text-sm"># no graph yet</div>
                <div className="text-text-2 text-xs max-w-sm leading-relaxed">
                  Nothing to render. Run the <span className="text-text-1">rebuild-graph</span> op to build the
                  memory graph from your vault.
                </div>
                <GhostButton testid="graph-rebuild" onClick={onRebuild} disabled={rebuilding}>
                  {rebuilding ? 'queuing…' : 'rebuild graph →'}
                </GhostButton>
              </div>
            ) : (
              <div ref={containerRef} data-testid="graph-canvas" className="absolute inset-0" />
            )}
          </div>
        </div>

        {/* RIGHT — inspector + conflicts + proposed preferences */}
        <aside
          data-testid="graph-rail"
          className="w-[320px] shrink-0 h-full overflow-y-auto bg-bg-1 border-l border-border-1"
        >
          <Inspector
            node={selectedNode}
            neighbors={neighbors}
            onFocusNeighbor={(id) => setSelectedId(id)}
          />
          <ConflictsSection onResolved={loadGraph} />
          <ProposedPreferencesSection />
        </aside>
      </div>
    </PageFrame>
  );
}

// The page chrome (keeps the global-memory testid the existing suite asserts, and
// the #conflicts / #proposed-preferences anchors the Home "resolve →" scrolls to).
function PageFrame({ children }: { children: React.ReactNode }) {
  return (
    <div data-testid="graph-page" className="absolute inset-0 z-20 bg-bg-0 font-mono overflow-hidden">
      {children}
    </div>
  );
}

// --- inspector ---------------------------------------------------------------
function Inspector({
  node, neighbors, onFocusNeighbor,
}: {
  node: GraphNode | null;
  neighbors: { id: string; label: string; relation: string | null }[];
  onFocusNeighbor: (id: string) => void;
}) {
  return (
    <section className="border-b border-border-1" data-testid="graph-inspector">
      <p className="px-3 py-2 text-[11px] text-text-3 select-none"># inspector</p>
      {!node ? (
        <p className="px-3 pb-3 text-text-3 italic text-xs">— click a node —</p>
      ) : (
        <div className="px-3 pb-3 flex flex-col gap-2 text-xs">
          {/* label rendered as a React text node → escaped. */}
          <div data-testid="inspector-label" className="text-text-1 break-words leading-snug">{node.label}</div>
          <div className="flex flex-wrap gap-1">
            {node.isGod && (
              <span data-testid="inspector-badge-god" className="px-1 border border-accent rounded-sm text-accent text-[10px]">god</span>
            )}
            {node.superseded && (
              <span data-testid="inspector-badge-superseded" className="px-1 border border-border-2 rounded-sm text-text-3 text-[10px]">superseded</span>
            )}
            {node.type && (
              <span className="px-1 border border-border-2 rounded-sm text-text-2 text-[10px]">{node.type}</span>
            )}
          </div>
          {node.community != null && (
            <KV k="community">{String(node.community)}</KV>
          )}
          {node.source_location && (
            <KV k="source"><span className="break-all">{node.source_location}</span></KV>
          )}
          {node.superseded && node.supersededBy && (
            <KV k="superseded by"><span className="break-all text-text-2">{node.supersededBy}</span></KV>
          )}
          <div>
            <p className="text-[11px] text-text-3 mt-1 mb-0.5"># neighbors ({neighbors.length})</p>
            {neighbors.length === 0
              ? <p className="text-text-3 italic">— none —</p>
              : (
                <ul className="flex flex-col gap-0.5">
                  {neighbors.map((n, i) => (
                    <li key={`${n.id}:${i}`}>
                      <button
                        type="button"
                        data-testid="inspector-neighbor"
                        onClick={() => onFocusNeighbor(n.id)}
                        className="w-full text-left px-1.5 py-0.5 rounded-sm border border-transparent hover:border-border-2 text-text-2 hover:text-text-1 transition-colors truncate"
                        title={n.label}
                      >
                        <span className="text-text-3">{n.relation || 'link'} · </span>{n.label}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
          </div>
        </div>
      )}
    </section>
  );
}

function KV({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[80px_1fr] gap-2">
      <span className="text-text-3">{k}</span>
      <span className="text-text-1 min-w-0">{children}</span>
    </div>
  );
}

// --- conflicts section -------------------------------------------------------
const CHOICES: { choice: ConflictChoice; label: string }[] = [
  { choice: 'keep-winner', label: 'keep A' },
  { choice: 'keep-loser', label: 'keep B' },
  { choice: 'write-your-own', label: 'write your own' },
  { choice: 'reconcile', label: 'reconcile' },
];

function ConflictsSection({ onResolved }: { onResolved: () => void }) {
  const [conflicts, setConflicts] = useState<Conflict[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [writing, setWriting] = useState<string | null>(null); // conflict id in "write your own" mode
  const [draft, setDraft] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [resolvedNote, setResolvedNote] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setError(null);
    try { setConflicts(await getConflicts()); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, []);
  useEffect(() => { load(); }, [load]);

  // HUMAN-GATED: this only runs from an explicit button click, never automatically.
  const resolve = useCallback(async (c: Conflict, choice: ConflictChoice, text?: string) => {
    setBusyId(c.id);
    try {
      await resolveConflict(c.id, { choice, ...(text ? { text } : {}) });
      setResolvedNote((m) => ({ ...m, [c.id]: choice === 'reconcile' ? 'queued an agent' : 'resolved' }));
      setWriting(null);
      setDraft('');
      await load();
      onResolved(); // superseding faded a node — refresh the graph
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  }, [load, onResolved]);

  const open = (conflicts || []).filter((c) => !c.resolved);

  return (
    <section id="conflicts" className="border-b border-border-1 scroll-mt-2" data-testid="conflicts-section">
      <p className="px-3 py-2 text-[11px] text-text-3 select-none"># conflicts</p>
      {error && <p className="px-3 pb-1 text-[11px] text-err break-words">{error}</p>}
      {conflicts == null ? (
        <p className="px-3 pb-3 text-text-3 italic text-xs">— loading —</p>
      ) : open.length === 0 ? (
        <p data-testid="conflicts-empty" className="px-3 pb-3 text-text-3 italic text-xs">
          — none — expect this to populate sparsely
        </p>
      ) : (
        <ul className="px-2 pb-2 flex flex-col gap-2">
          {open.map((c) => (
            <li
              key={c.id}
              data-testid={`conflict-${c.id}`}
              className="border border-border-1 rounded-sm bg-bg-0 p-2 text-xs flex flex-col gap-1.5"
            >
              <div className="text-text-3 text-[10px]">{c.scope}</div>
              {/* titles rendered as React text nodes → escaped */}
              <div className="grid grid-cols-2 gap-2">
                <div className="min-w-0">
                  <div className="text-text-3 text-[10px]">A (winner)</div>
                  <div data-testid={`conflict-${c.id}-winner`} className="text-text-1 break-words">{c.winnerTitle}</div>
                </div>
                <div className="min-w-0">
                  <div className="text-text-3 text-[10px]">B (loser)</div>
                  <div data-testid={`conflict-${c.id}-loser`} className="text-text-2 break-words">{c.loserTitle}</div>
                </div>
              </div>

              {resolvedNote[c.id] ? (
                <div data-testid={`conflict-${c.id}-resolved`} className="text-ok text-[11px]">✓ {resolvedNote[c.id]}</div>
              ) : writing === c.id ? (
                <div className="flex flex-col gap-1">
                  <textarea
                    data-testid={`conflict-${c.id}-draft`}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    placeholder="write the reconciled note…"
                    rows={2}
                    className="w-full resize-none bg-bg-1 border border-border-1 rounded-sm px-1.5 py-1 text-[11px] text-text-1 placeholder:text-text-3 focus:outline-none focus:border-border-2"
                  />
                  <div className="flex gap-1">
                    <GhostButton
                      testid={`conflict-${c.id}-submit`}
                      onClick={() => resolve(c, 'write-your-own', draft)}
                      disabled={busyId === c.id || !draft.trim()}
                    >
                      submit
                    </GhostButton>
                    <GhostButton testid={`conflict-${c.id}-cancel`} onClick={() => { setWriting(null); setDraft(''); }}>
                      cancel
                    </GhostButton>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap gap-1">
                  {CHOICES.map((ch) => (
                    <GhostButton
                      key={ch.choice}
                      testid={`conflict-${c.id}-${ch.choice}`}
                      disabled={busyId === c.id}
                      onClick={() => {
                        if (ch.choice === 'write-your-own') { setWriting(c.id); setDraft(''); }
                        else resolve(c, ch.choice);
                      }}
                    >
                      {ch.label}
                    </GhostButton>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// --- proposed preferences section --------------------------------------------
function ProposedPreferencesSection() {
  const [prefs, setPrefs] = useState<ProposedPreference[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try { setPrefs(await getProposedPreferences()); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const act = useCallback(async (id: string, kind: 'approve' | 'dismiss') => {
    setBusyId(id);
    try {
      await (kind === 'approve' ? approvePreference(id) : dismissPreference(id));
      setPrefs((cur) => (cur || []).filter((p) => p.id !== id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  }, []);

  return (
    <section id="proposed-preferences" className="scroll-mt-2" data-testid="proposed-preferences-section">
      <p className="px-3 py-2 text-[11px] text-text-3 select-none"># proposed preferences</p>
      {error && <p className="px-3 pb-1 text-[11px] text-err break-words">{error}</p>}
      {prefs == null ? (
        <p className="px-3 pb-3 text-text-3 italic text-xs">— loading —</p>
      ) : prefs.length === 0 ? (
        <p data-testid="preferences-empty" className="px-3 pb-3 text-text-3 italic text-xs">— none —</p>
      ) : (
        <ul className="px-2 pb-3 flex flex-col gap-2">
          {prefs.map((p) => (
            <li
              key={p.id}
              data-testid={`preference-${p.id}`}
              className="border border-border-1 rounded-sm bg-bg-0 p-2 text-xs flex flex-col gap-1.5"
            >
              {/* text rendered as a React text node → escaped */}
              <div className="text-text-1 break-words leading-snug">{p.text}</div>
              <div className="flex gap-1">
                <GhostButton testid={`preference-${p.id}-approve`} disabled={busyId === p.id} onClick={() => act(p.id, 'approve')}>
                  approve
                </GhostButton>
                <GhostButton testid={`preference-${p.id}-dismiss`} tone="warn" disabled={busyId === p.id} onClick={() => act(p.id, 'dismiss')}>
                  dismiss
                </GhostButton>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

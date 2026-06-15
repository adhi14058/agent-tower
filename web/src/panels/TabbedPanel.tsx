// The tabbed-panel SHELL. Per-session tab set (Plan 3 §6): Artifacts · Notes ·
// Memory. Diff/Files were REMOVED from the panel (their components are retained in
// the tree for reuse — Diff → session ⋯ git-diff drawer, Files → the Vault page).
// The Cost UI was fully stripped in §3d (its component is deleted; the backend cost
// engine stays dormant). The fallback (no active session) renders "# no session".
//
// v6 §4c — the panel FOLLOWS the board. When the App passes a feature `scope` (the
// `panelScope` contract pre-wired by P11), the panel renders the SAME feature-scoped
// Artifacts/Notes/Memory the board shows — never a stale session panel. When
// `scope.kind === 'session'` (or `scope` is absent) it keeps today's session-scoped
// behavior. The tab registry + testids stay identical across both scopes.
// HANDSHAKE: this is the panel-side half. App must pass `scope={panelScope}` to activate
// the feature scope (one line, owned by App's lane — App already derives `panelScope`).
// That App edit is OUT of this plan's file set; until it lands, `scope` is undefined and
// the panel stays session-scoped (zero regression). See the P13 REVIEW-ME.
//
// CANONICAL CONTRACT (P3 A7): `tabsFor(sessionId)` returns entries shaped
// `{ key, label, Component }`. Sibling plans install a real Component for their
// key via `setTabComponent(key, Component)`.
import { useEffect, useState } from 'react';
import type { PanelScope, SessionSummary, TabComponent, TabEntry, TabKey } from '../types';
import MemoryTab from '../components/tabs/MemoryTab';
import ArtifactsTab from '../components/tabs/ArtifactsTab';
import NotesTab from '../components/tabs/NotesTab';
import { FeatureArtifacts, FeatureMemory } from '../pages/FeatureBoard';
import { onFocusTab } from '../lib/panelNav';

// Fixed display order + labels. `Component` starts null (stub); siblings override.
const TAB_ORDER: { key: TabKey; label: string }[] = [
  { key: 'artifacts', label: 'Artifacts' },
  { key: 'notes', label: 'Notes' },
  { key: 'memory', label: 'Memory' },
];

// Mutable registry of real Components keyed by tab key. Empty = all stubs.
const componentRegistry = new Map<TabKey, TabComponent>();

// Sibling plans call this to install a real tab Component for `key` (P3 A7).
export function setTabComponent(key: TabKey, Component: TabComponent): void {
  componentRegistry.set(key, Component);
}

// Plan 2 installs the Memory tab; Plan 3 installs Artifacts; Notes is the third tab.
setTabComponent('memory', MemoryTab);
setTabComponent('artifacts', ArtifactsTab);
setTabComponent('notes', NotesTab);

// The canonical registry accessor. `sessionId` is accepted so a sibling could
// vary tabs per session; all tabs are uniform across sessions.
export function tabsFor(_sessionId?: string): TabEntry[] {
  return TAB_ORDER.map(({ key, label }) => ({
    key,
    label,
    Component: componentRegistry.get(key) ?? null,
  }));
}

interface TabbedPanelProps {
  session: SessionSummary | null;
  collapsed: boolean;
  onToggleCollapse: () => void;
  // v6 §4c: when a feature board is open the App passes a feature scope so the panel renders
  // the feature-scoped tiles (same content as the board). Absent/session → session-scoped.
  scope?: PanelScope;
}

// The feature-scoped tab body (spec §4c). The Artifacts tab is the feature artifact
// aggregation; Notes + Memory both surface the feature running log — §4c maps the feature's
// "notes/memory" to the single /api/memory/feature/log feed (there is no per-feature notes
// scratchpad in the flat-vault model, unlike a session's notes.md). Reuses the EXACT tiles
// the board renders, so the panel and board can never drift.
function FeatureTabBody({ tabKey, fid }: { tabKey: TabKey; fid: string }) {
  if (tabKey === 'artifacts') return <FeatureArtifacts fid={fid} />;
  return <FeatureMemory fid={fid} />;
}

export default function TabbedPanel({ session, collapsed, onToggleCollapse, scope }: TabbedPanelProps) {
  const [activeKey, setActiveKey] = useState<TabKey>('artifacts');
  const isFeatureScope = scope?.kind === 'feature';
  const tabs = tabsFor(session?.id);

  // External chrome (the pending-memory chip, §6.3) can focus a tab via the panelNav bus.
  useEffect(() => onFocusTab(setActiveKey), []);

  if (collapsed) {
    return (
      <div className="h-full flex flex-col items-center bg-bg-1 border-l border-border-1">
        <button
          type="button"
          onClick={onToggleCollapse}
          title="Expand panel"
          aria-label="Expand panel"
          className="m-1 px-1.5 py-1 rounded-sm border border-border-2 text-text-2 hover:border-accent hover:text-text-1 transition-colors"
        >
          ◧
        </button>
      </div>
    );
  }

  const active = tabs.find((t) => t.key === activeKey) ?? tabs[0];
  const Active = active.Component;

  return (
    <div className="h-full flex flex-col bg-bg-1 border-l border-border-1 min-w-0" data-testid="tabbed-panel" data-scope={isFeatureScope ? 'feature' : 'session'}>
      <div
        role="tablist"
        aria-label="Session panel"
        className="flex items-stretch border-b border-border-1 bg-bg-1 overflow-x-auto shrink-0"
      >
        {tabs.map((t) => {
          const isActive = t.key === active.key;
          return (
            <button
              key={t.key}
              role="tab"
              aria-selected={isActive}
              data-testid={`tab-${t.key}`}
              onClick={() => setActiveKey(t.key)}
              className={
                'px-3 py-1.5 font-mono text-xs whitespace-nowrap border-b transition-colors ' +
                (isActive
                  ? 'text-text-1 border-accent'
                  : 'text-text-2 border-transparent hover:text-text-1')
              }
            >
              {t.label}
            </button>
          );
        })}
        <div className="flex-1" />
        <button
          type="button"
          onClick={onToggleCollapse}
          title="Collapse panel"
          aria-label="Collapse panel"
          className="px-2 my-1 mr-1 rounded-sm border border-border-2 text-text-2 hover:border-accent hover:text-text-1 transition-colors"
        >
          ◨
        </button>
      </div>

      <div role="tabpanel" className="flex-1 overflow-auto min-h-0" data-testid={`panel-${active.key}`}>
        {/* Narrow `scope` directly (a boolean alias wouldn't narrow the union, so `scope.fid`
            below needs this exact check — don't "simplify" it to the alias). */}
        {scope?.kind === 'feature'
          ? <FeatureTabBody tabKey={active.key} fid={scope.fid} />
          : Active && session
            ? <Active session={session} />
            : (
              <div className="h-full w-full p-3 font-mono text-text-3 text-xs" data-testid="tab-stub">
                # no session
              </div>
            )}
      </div>
    </div>
  );
}

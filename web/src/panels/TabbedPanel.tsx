// The tabbed-panel SHELL. Fixed tab order: Artifacts · Notes · Diff · Cost ·
// Files · Memory. Each tab is a labeled STUB until a sibling plan supplies a real
// Component for its key.
//
// CANONICAL CONTRACT (P3 A7): `tabsFor(sessionId)` returns entries shaped
// `{ key, label, Component }`. Stub tabs have `Component: null` (and a `stubLabel`
// the shell renders). Sibling plans replace a stub by supplying a real Component
// for its key in the registry below — e.g. `setTabComponent('artifacts', ArtifactsTab)`.
import { useState } from 'react';
import type { SessionSummary, TabComponent, TabEntry, TabKey } from '../types';
import MemoryTab from '../components/tabs/MemoryTab';
import ArtifactsTab from '../components/tabs/ArtifactsTab';
import DiffTab from '../components/tabs/DiffTab';
import CostTab from '../components/tabs/CostTab';
import NotesTab from '../components/tabs/NotesTab';
import FilesTab from '../components/tabs/FilesTab';

// The six stub labels, rendered as code comments in --text-3.
const STUB_LABELS: Record<TabKey, string> = {
  artifacts: '# artifacts — built by Plan 3',
  notes: '# notes — built by Plan 2',
  diff: '# diff — built by Plan 5',
  cost: '# cost — built by Plan 5',
  files: '# files — built by Plan 3',
  memory: '# memory — built by Plan 2',
};

// Fixed display order + labels. `Component` starts null (stub); siblings override.
const TAB_ORDER: { key: TabKey; label: string }[] = [
  { key: 'artifacts', label: 'Artifacts' },
  { key: 'notes', label: 'Notes' },
  { key: 'diff', label: 'Diff' },
  { key: 'cost', label: 'Cost' },
  { key: 'files', label: 'Files' },
  { key: 'memory', label: 'Memory' },
];

// Mutable registry of real Components keyed by tab key. Empty = all stubs.
const componentRegistry = new Map<TabKey, TabComponent>();

// Sibling plans call this to install a real tab Component for `key` (P3 A7).
export function setTabComponent(key: TabKey, Component: TabComponent): void {
  componentRegistry.set(key, Component);
}

// Plan 2 installs the real Memory tab into the `memory` slot (replacing MemoryStub).
// This is the sibling-plan registration path the registry was designed for.
setTabComponent('memory', MemoryTab);
// Plan 3 installs the real Artifacts tab into the `artifacts` slot.
setTabComponent('artifacts', ArtifactsTab);
// Plan 5 installs the real Diff + Cost tabs into their slots (git status/diff/commit
// and transcript token usage × the bundled price table).
setTabComponent('diff', DiffTab);
setTabComponent('cost', CostTab);
// Phase E installs the real Notes + Files tabs.
setTabComponent('notes', NotesTab);
setTabComponent('files', FilesTab);

// The canonical registry accessor. `sessionId` is accepted so a sibling could
// vary tabs per session; the stub set is identical for every session.
export function tabsFor(_sessionId?: string): TabEntry[] {
  return TAB_ORDER.map(({ key, label }) => ({
    key,
    label,
    Component: componentRegistry.get(key) ?? null,
    stubLabel: STUB_LABELS[key],
  }));
}

interface TabbedPanelProps {
  session: SessionSummary | null;
  collapsed: boolean;
  onToggleCollapse: () => void;
}

export default function TabbedPanel({ session, collapsed, onToggleCollapse }: TabbedPanelProps) {
  const [activeKey, setActiveKey] = useState<TabKey>('artifacts');
  const tabs = tabsFor(session?.id);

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
    <div className="h-full flex flex-col bg-bg-1 border-l border-border-1 min-w-0" data-testid="tabbed-panel">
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
        {Active && session
          ? <Active session={session} />
          : (
            <div className="h-full w-full p-3 font-mono text-text-3 text-xs" data-testid="tab-stub">
              {active.stubLabel}
            </div>
          )}
      </div>
    </div>
  );
}

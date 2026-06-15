// The avatar rail (control-tower spine), v6 §5a/§5b — FEATURE AVATARS ONLY + a `+`
// (new feature) at the bottom. The 6 global views, search, Inbox and settings moved to
// the TopBar; the rail is now just the feature spine.
//
// §5b hover-expand: on hover-INTENT (a configurable dwell, default 700ms), the rail opens
// as a LEFT OVERLAY DRAWER — it widens OVER the content (no shift) and a light backdrop blur
// falls behind it. The spacer stays collapsed so the layout never moves. PINNING is different:
// a pinned rail is a permanent part of the layout, so the spacer grows to EXPANDED_W and PUSHES
// the content right (no overlay, no blur). Leaving collapses a hover-expansion. Three settings:
//   • railHoverExpand   — enable the hover behavior at all
//   • railHoverDelayMs  — the hover-intent dwell (ms) before it opens
//   • railExpandPinned  — persist it open + push content (the existing `tower.rail.pinned`)
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AppView, Feature, SessionSummary } from '../types';
import { useContextMenu } from './ContextMenu';
import type { MenuItem } from './ContextMenu';
import { useDialog } from '../hooks/useDialog';
import { STATUS_VAR, STATUS_GLOW, worstStatus } from '../lib/status';

const COLLAPSED_W = 52;
const EXPANDED_W = 196;

// Deterministic slate-tinted avatar color from the feature slug.
function avatarColor(slug: string): string {
  let h = 0;
  for (let i = 0; i < slug.length; i++) h = (h * 31 + slug.charCodeAt(i)) >>> 0;
  const hue = 200 + (h % 60); // cool blue→slate band, stays on-palette
  return `hsl(${hue} 24% 26%)`;
}

function initials(name: string): string {
  const parts = String(name).replace(/[-_/]/g, ' ').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

interface RailProps {
  features: Feature[];
  // The live ∪ dormant session list (same feed SessionColumn/HomePage use). The feature
  // avatar dot is computed CLIENT-SIDE via worstStatus(sessionsOfFeature) under the new
  // six-state model. Optional (defaults to []) — the dot then falls back to `inactive`.
  sessions?: SessionSummary[];
  activeFid: string | null;
  view: AppView;
  onSelectFeature: (fid: string) => void;
  onAddFeature?: () => void;
  /** Standardized feature-avatar context-menu items (§5e), supplied by App. */
  featureMenu?: (f: Feature) => MenuItem[];
  /** §5b — enable hover-expand (railHoverExpand). */
  hoverExpand?: boolean;
  /** §5b — hover-intent dwell in ms before the rail opens (railHoverDelayMs). */
  hoverDelayMs?: number;
  /** §5b — start pinned open (railExpandPinned). */
  expandPinned?: boolean;
}

export default function Rail({
  features, sessions = [], activeFid, view, onSelectFeature, onAddFeature, featureMenu,
  hoverExpand = true, hoverDelayMs = 700, expandPinned = false,
}: RailProps) {
  const openMenu = useContextMenu();
  const dialog = useDialog();

  // §9b — archived features leave the ACTIVE rail (they live on the Archived view; their
  // sessions stay attached). Filter them out of the avatar spine. Done as a memo so the
  // downstream rollup/render keys off the active set only.
  const activeFeatures = useMemo(() => features.filter((f) => !f.archived), [features]);
  // §4 — Untracked (the adhoc catch-all) is pinned at the BOTTOM of the rail, just above the
  // "+ new feature" button; it's not part of the main avatar list.
  const untrackedFeature = useMemo(() => activeFeatures.find((f) => f.id === 'untracked') || null, [activeFeatures]);
  const railFeatures = useMemo(() => activeFeatures.filter((f) => f.id !== 'untracked'), [activeFeatures]);

  // fid → its rolled-up worst status (the avatar dot).
  const statusByFid = useMemo(() => {
    const byFid = new Map<string, SessionSummary[]>();
    for (const s of sessions) {
      if (!byFid.has(s.feature)) byFid.set(s.feature, []);
      byFid.get(s.feature)!.push(s);
    }
    const out = new Map<string, ReturnType<typeof worstStatus>>();
    for (const f of activeFeatures) out.set(f.id, worstStatus(byFid.get(f.id) ?? []));
    return out;
  }, [sessions, activeFeatures]);

  // Hover-expand state: hovered is committed only after the hover-intent dwell.
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(() => {
    try { return localStorage.getItem('tower.rail.pinned') === '1'; } catch { return expandPinned; }
  });
  // If the setting flips pinned ON, reflect it (the setting is the persisted default).
  useEffect(() => { if (expandPinned) setPinned(true); }, [expandPinned]);

  const dwellRef = useRef<number | null>(null);
  const clearDwell = () => { if (dwellRef.current) { window.clearTimeout(dwellRef.current); dwellRef.current = null; } };
  useEffect(() => () => clearDwell(), []);

  const onEnter = () => {
    if (!hoverExpand) return;
    clearDwell();
    dwellRef.current = window.setTimeout(() => setHovered(true), Math.max(0, hoverDelayMs));
  };
  const onLeave = () => { clearDwell(); setHovered(false); };

  // All three settings govern independently: pinned persists open even when hover-expand
  // is OFF; hover-expand opens on hover-intent. (railHoverDelayMs gates `hovered` above.)
  const expanded = pinned || (hoverExpand && hovered);
  const togglePin = () => setPinned((v) => {
    const n = !v;
    try { localStorage.setItem('tower.rail.pinned', n ? '1' : '0'); } catch { /* ignore */ }
    return n;
  });

  // Default feature menu (Rename / Add repo…); App may override via `featureMenu`.
  const defaultFeatureMenu = (f: Feature): MenuItem[] => [
    {
      label: 'Rename feature',
      onClick: async () => {
        const name = await dialog.prompt('New feature name:', { title: 'Rename feature', default: f.name });
        if (name) await fetch(`/api/features/${f.id}/rename`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
      },
    },
    {
      label: 'Add repo…',
      onClick: async () => {
        const repo = await dialog.prompt('Repo path to add to this feature:', { title: `Add repo to ${f.name}` });
        if (repo) await fetch(`/api/features/${f.id}/repos`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: repo }) });
      },
    },
  ];
  const menuFor = featureMenu ?? defaultFeatureMenu;

  // A single feature avatar (shared by the main list + the pinned Untracked at the bottom).
  const renderFeature = (f: Feature) => {
    const isActive = (view.kind === 'feature' && view.fid === f.id) || activeFid === f.id;
    const roll = statusByFid.get(f.id) ?? 'inactive';
    const dot = STATUS_VAR[roll];
    const needs = roll === 'needs-you';
    return (
      <button
        key={f.id}
        type="button"
        onClick={() => onSelectFeature(f.id)}
        onContextMenu={(e) => openMenu(e, menuFor(f))}
        title={f.name}
        aria-label={`Feature ${f.name}`}
        aria-current={isActive ? 'page' : undefined}
        data-testid={`rail-feature-${f.id}`}
        className={'group relative flex items-center gap-2.5 rounded-sm border font-mono transition-colors '
          + (isActive ? 'border-accent bg-accent-bg' : 'border-transparent hover:bg-bg-2')}
      >
        <span
          className="relative grid place-items-center w-9 h-9 rounded-sm text-[11px] shrink-0 text-text-1 border border-border-2"
          style={{ background: avatarColor(f.slug || f.id) }}
        >
          {initials(f.name)}
          <span
            data-testid={`rail-feature-dot-${f.id}`}
            data-status={roll}
            className={'absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full border border-bg-1 ' + (roll === 'working' ? 'status-pulse' : '')}
            style={{ background: dot, boxShadow: STATUS_GLOW[roll] ? `0 0 8px ${dot}` : undefined }}
          />
          {needs && (
            <span className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-warn" data-testid={`rail-feature-needs-${f.id}`} aria-hidden />
          )}
        </span>
        <span
          className={'truncate text-xs text-left transition-opacity duration-150 ' + (expanded ? 'opacity-100' : 'opacity-0') + (isActive ? ' text-accent' : ' text-text-1')}
          aria-hidden={!expanded}
        >
          {f.name}
        </span>
      </button>
    );
  };

  // Blur the background only while the HOVER drawer is open (not when pinned — a persistent
  // blur would be tiresome). The drawer overlays content; the spacer holds the layout slot.
  const blurActive = expanded && !pinned;
  return (
    <>
      {/* Layout spacer — reserves the rail's slot in flow. COLLAPSED_W normally, so a HOVER
          expansion OVERLAYS the content (a left drawer, no shift). When PINNED, the rail is a
          permanent part of the layout, so the spacer grows to EXPANDED_W and PUSHES the content
          right (the rail then sits exactly over its own reserved slot, never over content). */}
      <div
        className="shrink-0 h-full transition-[width] duration-150 ease-out"
        style={{ width: pinned ? EXPANDED_W : COLLAPSED_W }}
        aria-hidden
        data-testid="rail-spacer"
      />

      {/* Light backdrop blur over the content while the hover-drawer is open (visual only —
          the drawer closes on mouse-leave, so the scrim never needs to capture clicks). */}
      <div
        data-testid="rail-scrim"
        aria-hidden
        className={'absolute inset-0 z-40 transition-opacity duration-200 pointer-events-none '
          + (blurActive ? 'opacity-100 glass-scrim' : 'opacity-0')}
      />

      {/* The rail — an absolute LEFT drawer. At rest it is COLLAPSED_W and looks like a normal
          rail; on hover-intent it widens to EXPANDED_W OVER the content (no push), with a drop
          shadow at its right seam. */}
      <nav
        aria-label="Features"
        data-testid="rail"
        data-expanded={expanded ? 'true' : 'false'}
        className={'absolute left-0 top-0 bottom-0 z-50 flex flex-col items-stretch py-2 bg-bg-1 border-r border-border-1 select-none overflow-hidden transition-[width] duration-150 ease-out'
          + (expanded && !pinned ? ' shadow-overlay' : '')}
        style={{ width: expanded ? EXPANDED_W : COLLAPSED_W }}
        onMouseEnter={onEnter}
        onMouseLeave={onLeave}
      >
      {/* feature avatars (Untracked excluded — it's pinned at the bottom) */}
      <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden flex flex-col items-stretch gap-1.5 px-1.5" data-testid="rail-features">
        {railFeatures.length === 0 && (
          <span className="text-text-3 text-[9px] font-mono text-center px-1 py-2">no features</span>
        )}
        {railFeatures.map(renderFeature)}
      </div>

      <div className="px-1.5 pt-1.5 mt-1.5 border-t border-border-1 flex flex-col gap-1.5">
        {/* §4 — Untracked (adhoc catch-all) pinned just above "+ new feature" */}
        {untrackedFeature && renderFeature(untrackedFeature)}
        <button
          type="button"
          onClick={onAddFeature}
          title="New feature"
          aria-label="New feature"
          data-testid="rail-add-feature"
          className="flex items-center gap-2.5 rounded-sm border border-border-2 text-text-2 hover:border-accent transition-colors font-mono"
        >
          <span className="grid place-items-center w-9 h-9 text-base shrink-0">+</span>
          <span className={'truncate text-xs transition-opacity duration-150 ' + (expanded ? 'opacity-100' : 'opacity-0')} aria-hidden={!expanded}>New feature</span>
        </button>
        {expanded && (
          <button
            type="button"
            data-testid="rail-pin"
            onClick={togglePin}
            aria-pressed={pinned}
            className="self-start px-2 py-0.5 text-text-3 hover:text-text-1 font-mono text-[10px]"
          >
            {pinned ? '📌 pinned' : '📌 pin'}
          </button>
        )}
      </div>
      </nav>
    </>
  );
}

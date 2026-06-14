// The avatar rail (control-tower spine), feature-first. Top: global-view buttons in
// order Home · Projects · Gallery · Memory · Vault · Ops · Inbox (Inbox carries the
// needs-you badge). Middle: FEATURE avatars (auto initials + deterministic color from
// the slug hash; status dot rolled up from the feature's sessions). Bottom: + feature,
// ⚙ settings. ⌘K is the at-scale switcher. Mono labels; 1px-bordered buttons, accent
// border on hover/active (no filled buttons) — Slate (Appendix A).
import type { AppView, Feature, GlobalViewKey } from '../types';
import { useContextMenu } from './ContextMenu';
import { useDialog } from '../hooks/useDialog';

const GLOBAL_VIEWS: { key: GlobalViewKey; glyph: string; label: string }[] = [
  { key: 'home', glyph: '▦', label: 'Home' },
  { key: 'projects', glyph: '▤', label: 'Projects' },
  { key: 'gallery', glyph: '◫', label: 'Gallery' },
  { key: 'memory', glyph: '◔', label: 'Memory' },
  { key: 'vault', glyph: '▥', label: 'Vault' },
  { key: 'ops', glyph: '⚒', label: 'Ops' },
  { key: 'inbox', glyph: '⚑', label: 'Inbox' },
];

const STATUS_COLOR: Record<string, string> = {
  'needs-you': 'var(--warn)', working: 'var(--warn)', active: 'var(--ok)',
  idle: 'var(--text-3)', exited: 'var(--err)', stopped: '#5a6a8c',
};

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

function railBtn(extra = ''): string {
  return 'grid place-items-center w-9 h-9 rounded-sm border text-text-1 border-border-2 hover:border-accent transition-colors font-mono ' + extra;
}

interface RailProps {
  features: Feature[];
  activeFid: string | null;
  view: AppView;
  onView: (v: AppView) => void;
  onSelectFeature: (fid: string) => void;
  onAddFeature?: () => void;
  onSettings?: () => void;
  onCommandPalette?: () => void;
  needsYouCount?: number;
}

export default function Rail({
  features, activeFid, view, onView, onSelectFeature,
  onAddFeature, onSettings, onCommandPalette, needsYouCount = 0,
}: RailProps) {
  const openMenu = useContextMenu();
  const dialog = useDialog();
  // Right-click a feature avatar: Rename feature (#8) + Add repo… (#9, reuses POST …/repos).
  const featureMenu = (f: Feature) => [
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
  return (
    // relative z-50 keeps the Rail's nav controls clickable above any z-40 drawer scrim
    // (NeedsYou / Artifact) — those slide in from the right and never overlap the Rail,
    // so navigating away (which closes the drawer via App's close-on-nav effect) stays reachable.
    <nav
      aria-label="Global navigation"
      data-testid="rail"
      className="relative z-50 flex flex-col items-center gap-2 py-2 px-1.5 bg-bg-1 border-r border-border-1 select-none shrink-0"
      style={{ width: 52 }}
    >
      <button
        type="button"
        onClick={onCommandPalette}
        title="Command palette (⌘K)"
        aria-label="Open command palette"
        data-testid="rail-cmdk"
        className={railBtn('text-text-2')}
      >
        ⌘K
      </button>

      <div className="w-6 h-px bg-border-1" aria-hidden />

      {/* global views */}
      <div className="flex flex-col items-center gap-1.5" data-testid="rail-globals">
        {GLOBAL_VIEWS.map((v) => {
          const isActive = view.kind === 'global' && view.key === v.key;
          const showBadge = v.key === 'inbox' && needsYouCount > 0;
          return (
            <button
              key={v.key}
              type="button"
              onClick={() => onView({ kind: 'global', key: v.key })}
              title={v.label}
              aria-label={v.label}
              aria-current={isActive ? 'page' : undefined}
              data-testid={`rail-global-${v.key}`}
              className={railBtn(isActive ? '!border-accent text-accent bg-accent-bg' : 'text-text-2') + ' relative text-base'}
            >
              {v.glyph}
              {showBadge && (
                <span
                  data-testid="needs-you-badge"
                  className="absolute -top-1 -right-1 min-w-[14px] h-[14px] px-0.5 grid place-items-center rounded-full bg-warn text-[9px] leading-none text-accent-text"
                >
                  {needsYouCount > 9 ? '9+' : needsYouCount}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="w-6 h-px bg-border-1" aria-hidden />

      {/* feature avatars */}
      <div className="flex-1 min-h-0 w-full overflow-y-auto flex flex-col items-center gap-1.5" data-testid="rail-features">
        {features.length === 0 && (
          <span className="text-text-3 text-[9px] font-mono text-center px-1">no features</span>
        )}
        {features.map((f) => {
          const isActive = (view.kind === 'feature' && view.fid === f.id) || activeFid === f.id;
          const dot = STATUS_COLOR[f.status] || 'var(--text-3)';
          const needs = f.status === 'needs-you';
          return (
            <button
              key={f.id}
              type="button"
              onClick={() => onSelectFeature(f.id)}
              onContextMenu={(e) => openMenu(e, featureMenu(f))}
              title={f.name}
              aria-label={`Feature ${f.name}`}
              aria-current={isActive ? 'page' : undefined}
              data-testid={`rail-feature-${f.id}`}
              className={'relative grid place-items-center w-9 h-9 rounded-sm border text-[11px] font-mono transition-colors '
                + (isActive ? 'border-accent text-text-1' : 'border-border-2 text-text-2 hover:border-accent')}
              style={{ background: avatarColor(f.slug || f.id) }}
            >
              {initials(f.name)}
              <span
                data-testid={`rail-feature-dot-${f.id}`}
                data-status={f.status}
                className={'absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full border border-bg-1 ' + (f.status === 'working' ? 'animate-pulse' : '')}
                style={{ background: dot }}
              />
              {needs && (
                <span className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-warn" data-testid={`rail-feature-needs-${f.id}`} aria-hidden />
              )}
            </button>
          );
        })}
      </div>

      <div className="w-6 h-px bg-border-1" aria-hidden />

      <button
        type="button"
        onClick={onAddFeature}
        title="New feature"
        aria-label="New feature"
        data-testid="rail-add-feature"
        className={railBtn('text-text-2 text-base')}
      >
        +
      </button>
      <button
        type="button"
        onClick={onSettings}
        title="Settings"
        aria-label="Settings"
        data-testid="rail-settings"
        className={railBtn('text-text-2 text-base')}
      >
        ⚙
      </button>
    </nav>
  );
}

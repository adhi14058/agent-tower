// The avatar rail (control-tower spine): global views at the top, project circles
// (auto initials + deterministic color) with overflow scroll in the middle, and
// add-project + settings at the bottom. A needs-you badge surfaces sessions that
// need attention. ⌘K is the at-scale switcher (the rail doesn't try to fit
// hundreds of circles). Mono everywhere; every button is 1px-bordered with an
// accent border on hover (no filled buttons).
import type { AppView, GlobalViewKey, ProjectSummary } from '../types';

const GLOBAL_VIEWS: { key: GlobalViewKey; glyph: string; label: string }[] = [
  { key: 'home', glyph: '▦', label: 'Home' },
  { key: 'memory', glyph: '◔', label: 'Memory' },
  { key: 'vault', glyph: '▤', label: 'Vault' },
  { key: 'ops', glyph: '⚒', label: 'Ops' },
  { key: 'inbox', glyph: '⚑', label: 'Inbox' },
];

// Deterministic phosphor-tinted circle color from the project name.
function circleColor(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  const hue = 90 + (h % 80); // green→teal band, stays on-palette
  return `hsl(${hue} 30% 26%)`;
}

function initials(name: string): string {
  const parts = String(name).replace(/[-_/]/g, ' ').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function railBtn(extra = ''): string {
  return (
    'grid place-items-center w-9 h-9 rounded-sm border text-text-1 ' +
    'border-border-2 hover:border-accent transition-colors font-mono ' + extra
  );
}

interface RailProps {
  view: AppView;
  onView: (v: AppView) => void;
  projects: ProjectSummary[];
  activeProjectPath: string | null;
  onSelectProject: (p: ProjectSummary) => void;
  needsYouCount?: number;
  linkedPaths?: Set<string>;
  onAddProject?: () => void;
  onSettings?: () => void;
  onCommandPalette?: () => void;
}

export default function Rail({
  view, onView, projects, activeProjectPath, onSelectProject,
  needsYouCount = 0, linkedPaths = new Set(), onAddProject, onSettings, onCommandPalette,
}: RailProps) {
  return (
    <nav
      aria-label="Global navigation"
      data-testid="rail"
      className="flex flex-col items-center gap-2 py-2 px-1.5 bg-bg-1 border-r border-border-1 select-none shrink-0"
      style={{ width: 52 }}
    >
      {/* command palette / search */}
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
      <div className="flex flex-col items-center gap-1.5">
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
              className={railBtn(isActive ? '!border-accent text-accent' : 'text-text-2') + ' relative text-base'}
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

      {/* project circles, overflow-scroll */}
      <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden flex flex-col items-center gap-1.5 py-0.5" data-testid="rail-projects">
        {projects.map((p) => {
          const isActive = view.kind === 'project' && activeProjectPath === p.path;
          const linked = linkedPaths.has(p.path);
          return (
            <button
              key={p.path}
              type="button"
              onClick={() => onSelectProject(p)}
              title={`${p.name}\n${p.path}`}
              aria-label={`Project ${p.name}${linked ? ' (linked)' : ''}`}
              aria-current={isActive ? 'page' : undefined}
              data-testid={`rail-project-${p.path}`}
              className={
                'relative grid place-items-center w-9 h-9 rounded-sm border text-[11px] font-mono ' +
                'transition-colors ' +
                (isActive ? 'border-accent text-text-1' : 'border-border-2 text-text-2 hover:border-accent')
              }
              style={{ background: circleColor(p.name) }}
            >
              {initials(p.name)}
              {linked && (
                <span
                  title="auto-tracked (linked) project"
                  className="absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full bg-bg-1 border border-accent"
                  aria-hidden
                />
              )}
            </button>
          );
        })}
      </div>

      <div className="w-6 h-px bg-border-1" aria-hidden />

      {/* add project + settings */}
      <button
        type="button"
        onClick={onAddProject}
        title="Add project"
        aria-label="Add project"
        data-testid="rail-add-project"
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

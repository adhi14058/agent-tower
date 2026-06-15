// The top bar (v6 §5a — design-locked). LEFT: the ◆ Tower brand + the 6 global views
// as LABELED pills (Home · Projects · Gallery · Memory · Vault · Ops) with real
// line-icons (inline lucide-style SVGs, no new dep) and a filled-pill active state.
// RIGHT (utilities, in order): a visible search pill (⌘K hint, opens the palette),
// the Inbox pill (red-tinted + auto-highlight when needs-you > 0, calm grey at 0), and
// settings ⚙. The pills used to live in the rail; they move HERE — the rail keeps only
// feature avatars + `+`. Testids preserved from the rail (`rail-global-*`,
// `rail-settings`, `needs-you-badge`) so out-of-lane specs that click them stay green.
import type { GlobalViewKey } from '../types';
import { useDialog } from '../hooks/useDialog';

// One view-pill spec. `glyph` is an inline SVG line-icon (a small JSX element), keeping
// the icon set self-contained (no lucide/phosphor dependency).
interface ViewPill { key: GlobalViewKey; label: string; icon: JSX.Element }

// Minimal lucide-style stroked icons (1.6px, 16×16, currentColor). One per global view.
const I = (paths: JSX.Element) => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden className="shrink-0">
    {paths}
  </svg>
);

const HOME_VIEWS: ViewPill[] = [
  { key: 'home', label: 'Home', icon: I(<><path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V21h14V9.5" /></>) },
  { key: 'projects', label: 'Projects', icon: I(<><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9h18" /><path d="M8 4v5" /></>) },
  { key: 'gallery', label: 'Gallery', icon: I(<><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="8.5" cy="8.5" r="1.5" /><path d="m21 15-4.5-4.5L4 21" /></>) },
  { key: 'memory', label: 'Memory', icon: I(<><circle cx="12" cy="12" r="3" /><circle cx="5" cy="6" r="2" /><circle cx="19" cy="7" r="2" /><path d="M7 7l3 3M17 8l-3 2" /></>) },
  { key: 'vault', label: 'Vault', icon: I(<><path d="M3 7l9-4 9 4v6c0 5-4 7-9 8-5-1-9-3-9-8z" /></>) },
  { key: 'ops', label: 'Ops', icon: I(<><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1" /><circle cx="12" cy="12" r="3.2" /></>) },
];

// "Add repo" — a folder with a small plus (local-path project registration, §9a).
const AddRepoIcon = I(<><path d="M3 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v3" /><path d="M3 7v10a2 2 0 0 0 2 2h7" /><path d="M16 16h6M19 13v6" /></>);
const SearchIcon = I(<><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></>);
const InboxIcon = I(<><path d="M22 12h-6l-2 3h-4l-2-3H2" /><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11Z" /></>);
const GearIcon = I(<><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" /></>);

interface TopBarProps {
  view: { kind: 'global'; key: GlobalViewKey } | { kind: 'feature'; fid: string } | { kind: 'project'; pseg: string };
  onView: (key: GlobalViewKey) => void;
  onOpenPalette: () => void;
  inboxCount: number;
  onOpenInbox: () => void;
  onOpenSettings: () => void;
  /** §9a — optional refresh hook fired after a repo is registered, so the new project
   *  surfaces without a manual reload. Defaults to a no-op (App may wire its refresh). */
  onAddedRepo?: () => void;
}

export default function TopBar({
  view, onView, onOpenPalette, inboxCount, onOpenInbox, onOpenSettings, onAddedRepo,
}: TopBarProps) {
  const dialog = useDialog();
  const isActive = (key: GlobalViewKey) => view.kind === 'global' && view.key === key;
  const hasInbox = inboxCount > 0;

  // §9a — register an existing LOCAL repo path as a first-class Project. A small modal
  // prompts for the path; POST /api/projects validates + trackProject()s it. On success we
  // land the user on the Projects page (where it now appears + is attachable to any feature)
  // and fire the optional refresh hook. No git clone / remote — local-path registration only.
  async function addRepo() {
    const repoPath = await dialog.prompt('Local repo path to add as a Project:', {
      title: 'Add repo', placeholder: '/absolute/path/to/repo',
    });
    if (!repoPath) return;
    try {
      const res = await fetch('/api/projects', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: repoPath }),
      });
      if (!res.ok) {
        const msg = await res.json().catch(() => ({}));
        await dialog.alert(`Could not add repo: ${msg.error || res.statusText}`, { title: 'Add repo' });
        return;
      }
      onAddedRepo?.();
      onView('projects');
    } catch (e) {
      await dialog.alert(`Could not add repo: ${e instanceof Error ? e.message : String(e)}`, { title: 'Add repo' });
    }
  }

  return (
    <header
      data-testid="top-bar"
      className="glass-bar shrink-0 h-11 flex items-center gap-3 px-3 border-b border-border-1 select-none"
    >
      {/* brand */}
      <div className="flex items-center gap-1.5 pr-1 shrink-0" data-testid="topbar-brand">
        <span className="text-accent text-sm leading-none" aria-hidden>◆</span>
        <span className="text-text-1 text-xs font-mono tracking-tight">Tower</span>
      </div>

      {/* LEFT: labeled view-pills */}
      <nav aria-label="Global views" className="flex items-center gap-1 min-w-0" data-testid="topbar-views">
        {HOME_VIEWS.map((v) => {
          const active = isActive(v.key);
          return (
            <button
              key={v.key}
              type="button"
              onClick={() => onView(v.key)}
              aria-current={active ? 'page' : undefined}
              data-testid={`rail-global-${v.key}`}
              title={v.label}
              className={
                'flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-mono transition-colors border '
                + (active
                  ? 'border-transparent text-accent-text bg-gradient-to-br from-accent to-accent-soft shadow-[0_0_10px_var(--accent-bg)]'
                  : 'border-transparent text-text-2 hover:text-text-1 hover:bg-bg-2')
              }
            >
              {v.icon}
              <span className="hidden sm:inline">{v.label}</span>
            </button>
          );
        })}
      </nav>

      {/* spacer pushes the utilities cluster to the right */}
      <div className="flex-1 min-w-0" />

      {/* RIGHT: utilities — add-repo → search → Inbox → settings */}
      <div className="flex items-center gap-2 shrink-0" data-testid="topbar-utils">
        <button
          type="button"
          onClick={addRepo}
          data-testid="topbar-add-repo"
          aria-label="Add repo as project"
          title="Add a local repo as a Project"
          // §6b — the primary CTA (the ref's "＋ Add repo" .btn): accent gradient + glow + fg.
          className="btn-primary flex items-center gap-1.5 px-2.5 py-1 rounded-md font-medium hover:brightness-110 transition-[filter]"
        >
          {AddRepoIcon}
          <span className="text-[11px] font-mono hidden lg:inline">Add repo</span>
        </button>

        <button
          type="button"
          onClick={onOpenPalette}
          data-testid="topbar-search"
          aria-label="Search (⌘K)"
          title="Search everything (⌘K)"
          className="flex items-center gap-2 pl-2 pr-2 py-1 rounded-md border border-border-2 text-text-3 hover:text-text-1 hover:border-accent transition-colors"
        >
          <span className="text-text-2">{SearchIcon}</span>
          <span className="text-[11px] font-mono hidden md:inline">Search</span>
          <kbd className="hidden md:inline px-1 py-px rounded-sm bg-bg-2 border border-border-2 text-[9px] font-mono text-text-3">⌘K</kbd>
        </button>

        <button
          type="button"
          onClick={onOpenInbox}
          data-testid="rail-global-inbox"
          aria-label={hasInbox ? `Inbox, ${inboxCount} need you` : 'Inbox'}
          aria-haspopup="dialog"
          title="Inbox — sessions, ops & more that need you"
          className={
            'relative flex items-center gap-1.5 px-2 py-1 rounded-md border text-[11px] font-mono transition-colors '
            + (hasInbox
              ? 'border-err/60 text-err bg-err/10 hover:bg-err/15'
              : 'border-border-2 text-text-3 hover:text-text-1 hover:border-accent')
          }
        >
          {InboxIcon}
          <span className="hidden md:inline">Inbox</span>
          {hasInbox && (
            <span
              data-testid="needs-you-badge"
              className="min-w-[15px] h-[15px] px-1 grid place-items-center rounded-full bg-err text-[9px] leading-none text-accent-text"
            >
              {inboxCount > 9 ? '9+' : inboxCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          data-testid="rail-settings"
          aria-label="Settings"
          aria-current={isActive('settings') ? 'page' : undefined}
          title="Settings"
          className={
            'grid place-items-center w-8 h-8 rounded-md border transition-colors '
            + (isActive('settings') ? 'border-accent text-accent' : 'border-border-2 text-text-2 hover:text-text-1 hover:border-accent')
          }
        >
          {GearIcon}
        </button>
      </div>
    </header>
  );
}

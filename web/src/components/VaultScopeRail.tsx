// §8e — the vault page's far-left SCOPE RAIL. Picks what the middle adaptive tree
// shows; abstracts the flat, scope-as-data vault into six meaningful views. The flat
// on-disk vault (sessions are id-keyed, scope is a field) is opaque on its own — this
// rail is the "meaning" layer the spec calls for.
//
// Slate chrome: 1px-bordered mono rows, accent border + tinted fill on the active scope
// (no filled buttons), generous spacing.

export type VaultScope = 'sessions' | 'features' | 'memory' | 'projects' | 'preferences' | 'artifacts' | 'archived';

// Order + glyph + label for each scope (glyphs echo the Rail's Unicode idiom so the
// vault page reads as part of the same shell; FileIcon carries the per-file SVG icons).
const SCOPES: { scope: VaultScope; glyph: string; label: string }[] = [
  { scope: 'sessions', glyph: '◇', label: 'Sessions' },
  { scope: 'features', glyph: '◆', label: 'Features' },
  { scope: 'memory', glyph: '◔', label: 'Memory' },
  { scope: 'projects', glyph: '▤', label: 'Projects' },
  { scope: 'preferences', glyph: '☆', label: 'Preferences' },
  { scope: 'artifacts', glyph: '▦', label: 'Artifacts' },
  { scope: 'archived', glyph: '⌗', label: 'Archived' },
];

interface VaultScopeRailProps {
  scope: VaultScope;
  onScope: (scope: VaultScope) => void;
}

export default function VaultScopeRail({ scope, onScope }: VaultScopeRailProps) {
  return (
    <nav
      data-testid="vault-scope-rail"
      aria-label="Vault scopes"
      className="w-44 shrink-0 h-full flex flex-col bg-bg-1 border-r border-border-1"
    >
      <div className="px-3 py-2 border-b border-border-1 font-mono text-text-3 text-xs"># scope</div>
      <div className="flex-1 overflow-auto py-1.5 px-1.5 flex flex-col gap-0.5">
        {SCOPES.map(({ scope: s, glyph, label }) => {
          const active = s === scope;
          return (
            <button
              key={s}
              type="button"
              data-testid={`vault-scope-${s}`}
              aria-current={active ? 'page' : undefined}
              onClick={() => onScope(s)}
              className={
                'w-full flex items-center gap-2 px-2.5 py-1.5 text-left font-mono text-xs rounded-sm ' +
                'transition-colors border ' +
                (active
                  ? 'bg-accent-bg text-text-1 border-accent'
                  : 'text-text-2 hover:text-text-1 hover:bg-bg-2/50 border-transparent')
              }
            >
              <span className="w-4 text-center shrink-0" aria-hidden="true">{glyph}</span>
              <span className="truncate">{label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}

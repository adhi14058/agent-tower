/** @type {import('tailwindcss').Config} */
// Theme-token mapping (v6 §6a). The token *values* live in src/styles/tokens.css as CSS
// variables under :root[data-theme="…"] (the single source of truth, multi-theme: Aurora
// Solid default + Slate Pro alternate); the theme below maps SEMANTIC utility names onto
// those vars, so switching `data-theme` on <html> re-points everything with zero edits.
// IBM Plex Sans for UI chrome, JetBrains Mono for terminal/code.
export default {
  content: ['./index.html', './src/**/*.{js,jsx,ts,tsx}'],
  theme: {
    colors: {
      transparent: 'transparent',
      current: 'currentColor',
      bg: {
        0: 'var(--bg-0)',
        1: 'var(--bg-1)',
        2: 'var(--bg-2)',
        terminal: 'var(--bg-terminal)',
      },
      // The card/raised-content surface (§6b). Distinct from the bg ramp so cards can sit
      // a touch lighter than the chrome they're on.
      surface: 'var(--surface)',
      text: {
        1: 'var(--text-1)',
        2: 'var(--text-2)',
        3: 'var(--text-3)',
      },
      border: {
        1: 'var(--border-1)',
        2: 'var(--border-2)',
        hairline: 'var(--hairline)',
      },
      accent: {
        DEFAULT: 'var(--accent)',
        soft: 'var(--accent-soft)',
        bg: 'var(--accent-bg)',
        text: 'var(--accent-text)',
      },
      // The 6-state status palette (§6d). Consumers that need the glow compose it inline
      // (lib/status.ts STATUS_GLOW) — these map the dot/badge fills.
      status: {
        'needs-you': 'var(--status-needs-you)',
        working: 'var(--status-working)',
        new: 'var(--status-new)',
        idle: 'var(--status-idle)',
        error: 'var(--status-error)',
        inactive: 'var(--status-inactive)',
      },
      ok: 'var(--ok)',
      warn: 'var(--warn)',
      err: 'var(--err)',
    },
    fontFamily: {
      ui: ['IBM Plex Sans', 'system-ui', '-apple-system', 'Segoe UI', 'sans-serif'],
      mono: ['JetBrains Mono', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
    },
    borderRadius: {
      none: '0',
      sm: 'var(--radius-sm)',
      DEFAULT: 'var(--radius-md)',
      md: 'var(--radius-md)',
      lg: 'var(--radius)',
      pill: '9999px',
      full: '9999px',
    },
    extend: {
      borderColor: {
        DEFAULT: 'var(--border-1)',
      },
      spacing: {
        gap: 'var(--gap)',
      },
      // Elevation steps (§6c): card → overlay (deeper) → modal (deepest). Token-backed so
      // each theme tunes its own depth (Aurora deeper/glowy, Slate Pro flatter).
      boxShadow: {
        card: 'var(--shadow-card)',
        overlay: 'var(--shadow-overlay)',
        modal: 'var(--shadow-modal)',
        glow: 'var(--accent-glow)',
      },
      // One shared motion set (§6c). prefers-reduced-motion zeroes the animations in
      // index.css; these durations let utility classes reference the same grammar.
      transitionDuration: {
        modal: 'var(--motion-modal)',
        drawer: 'var(--motion-drawer)',
        panel: 'var(--motion-panel)',
      },
      keyframes: {
        // scale+fade 95→100% (§6c). Transform-only (no translate) so it composes with any
        // centering strategy (grid place-items-center or absolute translate).
        modalIn: {
          '0%': { opacity: '0', transform: 'scale(0.95)' },
          '100%': { opacity: '1', transform: 'scale(1)' },
        },
        drawerIn: {
          '0%': { transform: 'translateX(100%)' },
          '100%': { transform: 'translateX(0)' },
        },
        panelFade: {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
      },
      animation: {
        modalIn: 'modalIn var(--motion-modal) var(--ease-out)',
        drawerIn: 'drawerIn var(--motion-drawer) var(--ease-out)',
        panelFade: 'panelFade var(--motion-panel) var(--ease-out)',
      },
    },
  },
  plugins: [],
};

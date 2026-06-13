/** @type {import('tailwindcss').Config} */
// Slate theme — generated from spec v4 Appendix A. IBM Plex Sans for UI chrome,
// JetBrains Mono for terminal/code. The token *values* live in src/styles/tokens.css
// as CSS variables (single source of truth); the theme below maps utility names onto them.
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
      text: {
        1: 'var(--text-1)',
        2: 'var(--text-2)',
        3: 'var(--text-3)',
      },
      border: {
        1: 'var(--border-1)',
        2: 'var(--border-2)',
      },
      accent: {
        DEFAULT: 'var(--accent)',
        soft: 'var(--accent-soft)',
        bg: 'var(--accent-bg)',
        text: 'var(--accent-text)',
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
    },
  },
  plugins: [],
};

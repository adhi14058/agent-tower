/** @type {import('tailwindcss').Config} */
// Phosphor theme — generated from spec Appendix A. Mono everywhere (including nav).
// The token *values* live in src/styles/tokens.css as CSS variables so a single
// source of truth drives both Tailwind utilities and raw CSS; the theme below
// maps utility names onto those variables.
export default {
  content: ['./index.html', './src/**/*.{js,jsx,ts,tsx}'],
  theme: {
    // Replace the default palette entirely — no stray blues/purples leak in.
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
        text: 'var(--accent-text)',
      },
      ok: 'var(--ok)',
      warn: 'var(--warn)',
      err: 'var(--err)',
    },
    fontFamily: {
      mono: ['JetBrains Mono', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      ui: ['JetBrains Mono', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
    },
    borderRadius: {
      none: '0',
      sm: 'var(--radius-sm)',
      DEFAULT: 'var(--radius-md)',
      md: 'var(--radius-md)',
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

// §8f — VS Code-style file/folder icons for the vault tree (and anywhere files appear).
// Inline SVG, NO new dependency: a small curated icon set keyed by extension with a
// generic file-glyph fallback, plus open/closed folder glyphs and special icons for a
// few known dirs (artifacts/, memory/, _archive/). Colors flow through the theme tokens
// (var(--text-2), var(--accent), …) so P15's restyle re-tints everything for free.
//
// Design: every file uses the same "page with a folded corner" silhouette, tinted by a
// per-extension accent and overlaid with a tiny type token (a glyph drawn in SVG, not a
// font), so the tree reads like a familiar file explorer while staying dependency-free
// and one-component-per-row cheap.

interface FileIconProps {
  name: string;
  isDir: boolean;
  open?: boolean;
  className?: string;
}

// Per-extension accent color (CSS var or literal). Unknown extensions fall back to the
// muted text token so the generic page glyph still reads as "a file".
const EXT_COLOR: Record<string, string> = {
  ts: '#3178c6', tsx: '#3178c6',
  js: '#e8c14a', jsx: '#e8c14a', mjs: '#e8c14a', cjs: '#e8c14a',
  json: '#e8a13a',
  md: '#5aa7e0', markdown: '#5aa7e0',
  html: '#e06c45', htm: '#e06c45',
  css: '#56a3d8', scss: '#cd6799',
  png: '#7fbf8f', jpg: '#7fbf8f', jpeg: '#7fbf8f', gif: '#7fbf8f', webp: '#7fbf8f', avif: '#7fbf8f',
  svg: '#e0a13a',
  pdf: '#e05545',
  csv: '#5fb37a', tsv: '#5fb37a',
  yml: '#c45e5e', yaml: '#c45e5e', toml: '#c45e5e',
  sh: '#7fbf8f', bash: '#7fbf8f',
  py: '#4f86c6',
  txt: 'var(--text-2)', log: 'var(--text-2)',
  xml: '#e06c45',
};

// A short uppercase type token drawn inside the page (mirrors VS Code's badge idea but
// font-free — a couple of glyphs are kept tiny so they fit the 14px page body).
const EXT_TOKEN: Record<string, string> = {
  ts: 'TS', tsx: 'TS', js: 'JS', jsx: 'JS', mjs: 'JS', cjs: 'JS',
  json: '{ }', md: 'M', markdown: 'M', html: '<>', htm: '<>',
  css: '#', scss: '#', yml: 'Y', yaml: 'Y', toml: 'T',
  sh: '$', bash: '$', py: 'PY', csv: '▦', tsv: '▦', xml: '<>',
};

function extOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i + 1).toLowerCase() : '';
}

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg']);

// Known dirs get a hinting glyph so the tree calls out structure at a glance.
function dirToken(name: string): string | null {
  if (name === 'artifacts') return '◫';
  if (name === 'memory') return '◔';
  if (name === '_archive') return '⌗';
  return null;
}

export default function FileIcon({ name, isDir, open, className }: FileIconProps) {
  const base = 'inline-block shrink-0 align-[-2px]';
  const cls = className ? `${base} ${className}` : base;

  if (isDir) {
    const special = dirToken(name);
    // Open vs closed folder silhouette (a lifted flap when open).
    return (
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className={cls}>
        {open ? (
          <path
            d="M1.5 4.2c0-.5.4-.9.9-.9h3.2l1.1 1.3h6.5c.5 0 .9.4.9.9v.5H3.6c-.5 0-.9.3-1 .8L1.5 12V4.2zM2.7 13l1.2-5.1c.05-.25.27-.4.5-.4h11l-1.3 5.2c-.06.25-.28.3-.5.3H2.7z"
            fill="var(--text-2)"
          />
        ) : (
          <path
            d="M1.5 4.2c0-.5.4-.9.9-.9h3.2l1.1 1.3h6.9c.5 0 .9.4.9.9v6.3c0 .5-.4.9-.9.9H2.4c-.5 0-.9-.4-.9-.9V4.2z"
            fill="var(--text-2)"
          />
        )}
        {special && (
          <text x="8.2" y="11" textAnchor="middle" fontSize="6" fill="var(--bg-1, #141833)" fontWeight="700">
            {special}
          </text>
        )}
      </svg>
    );
  }

  const ext = extOf(name);
  const color = EXT_COLOR[ext] || 'var(--text-3)';
  const isImage = IMAGE_EXT.has(ext);
  const token = EXT_TOKEN[ext];

  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className={cls}>
      {/* page silhouette with a folded corner */}
      <path
        d="M3.3 1.5h6.1l3.3 3.3v9.2c0 .3-.2.5-.5.5H3.3c-.3 0-.5-.2-.5-.5V2c0-.3.2-.5.5-.5z"
        fill="none"
        stroke={color}
        strokeWidth="1"
        opacity="0.9"
      />
      <path d="M9.4 1.5v3.3h3.3" fill="none" stroke={color} strokeWidth="1" opacity="0.9" />
      {isImage ? (
        // image files get a little picture mark instead of a text token
        <>
          <circle cx="6" cy="8" r="1.1" fill={color} />
          <path d="M4 12.2l2-2.4 1.6 1.7 2-2.4 2 3.1z" fill={color} opacity="0.85" />
        </>
      ) : token ? (
        <text x="7.8" y="11.4" textAnchor="middle" fontSize="4.6" fill={color} fontWeight="700">
          {token}
        </text>
      ) : (
        // generic fallback: two body lines (a plain document)
        <>
          <line x1="5" y1="9" x2="10.5" y2="9" stroke={color} strokeWidth="0.9" opacity="0.7" />
          <line x1="5" y1="11.2" x2="10.5" y2="11.2" stroke={color} strokeWidth="0.9" opacity="0.7" />
        </>
      )}
    </svg>
  );
}

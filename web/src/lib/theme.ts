// Theme application (v6 §6a/§6e). A theme = a token set under :root[data-theme="…"]
// (tokens.css). Switching = stamp `data-theme` on <html>; "reduce transparency" stamps
// `data-reduce-transparency`. Both are mirrored to localStorage (`tower.*`) so the
// pre-paint script in index.html can re-stamp before first paint (no FOUC), and read back
// from the server's persisted settings on boot. The server's settings.json is the durable
// source; localStorage is the fast pre-paint cache.

export type ThemeName = 'aurora-solid' | 'slate-pro';
export const THEMES: ThemeName[] = ['aurora-solid', 'slate-pro'];
export const DEFAULT_THEME: ThemeName = 'aurora-solid';

const THEME_KEY = 'tower.theme';
const REDUCE_KEY = 'tower.reduceTransparency';

function isTheme(v: unknown): v is ThemeName {
  return v === 'aurora-solid' || v === 'slate-pro';
}

/** Apply the theme to <html> + cache it for the pre-paint script. Unknown values fall
 *  back to the default so a bad setting can never leave the app unthemed. */
export function applyTheme(theme: unknown): void {
  if (typeof document === 'undefined') return;
  const name: ThemeName = isTheme(theme) ? theme : DEFAULT_THEME;
  document.documentElement.setAttribute('data-theme', name);
  try { localStorage.setItem(THEME_KEY, name); } catch { /* storage blocked */ }
}

/** Apply the "reduce transparency" guardrail (§6e) to <html> + cache it. */
export function applyReduceTransparency(on: unknown): void {
  if (typeof document === 'undefined') return;
  const flag = on === true || on === 'true' || on === 1;
  if (flag) document.documentElement.setAttribute('data-reduce-transparency', 'true');
  else document.documentElement.removeAttribute('data-reduce-transparency');
  try { localStorage.setItem(REDUCE_KEY, flag ? '1' : '0'); } catch { /* storage blocked */ }
}

/** Stamp both from a settings object (server view). Tolerant of missing keys. */
export function applyThemeSettings(settings: { theme?: unknown; reduceTransparency?: unknown } | null | undefined): void {
  if (!settings) return;
  if (settings.theme !== undefined) applyTheme(settings.theme);
  if (settings.reduceTransparency !== undefined) applyReduceTransparency(settings.reduceTransparency);
}

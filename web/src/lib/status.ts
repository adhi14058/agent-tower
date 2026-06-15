// The single source of status presentation for the six-state lifecycle model
// (spec §2a). Every consumer (Rail / SessionTree / HomePage / FeatureBoard) maps a
// SessionStatus through THESE tables — never a local color/rank map — so the model
// stays consistent. Palette VALUES are owned by P15 (§6d): we emit CSS custom-property
// NAMES here (token-driven), not hex.
import type { SessionStatus } from '../types';

// Order = "worst first" for feature/group rollups (needs-you is most actionable; it
// surfaces above an in-flight working turn so a finished agent never hides behind one).
export const STATUS_RANK: Record<SessionStatus, number> = {
  'needs-you': 5, working: 4, new: 3, error: 2, idle: 1, inactive: 0,
};

export const STATUS_LABEL: Record<SessionStatus, string> = {
  'needs-you': 'needs you', working: 'working', new: 'new', error: 'error',
  idle: 'idle', inactive: 'inactive',
};

// Map a state to a CSS custom-property name (the per-theme status palette, defined by
// P15 §6d). The `--status-*` token is the PRIMARY reference; a CSS fallback to the nearest
// existing semantic token (--ok/--warn/--err/--text-3) renders the dot in the P3→P15 interim
// before P15 lands the palette — and goes inert the moment P15 defines the token (it wins).
// We do NOT define --status-* here (tokens.css is P15's lane).
export const STATUS_VAR: Record<SessionStatus, string> = {
  'needs-you': 'var(--status-needs-you, var(--warn))',
  working: 'var(--status-working, var(--warn))',
  new: 'var(--status-new, var(--ok))',
  error: 'var(--status-error, var(--err))',
  idle: 'var(--status-idle, var(--text-3))',
  inactive: 'var(--status-inactive, var(--text-3))',
};

// Dots that carry a glow (P15 §6d): needs-you/working/new/error. idle/inactive flat.
export const STATUS_GLOW: Record<SessionStatus, boolean> = {
  'needs-you': true, working: true, new: true, error: true, idle: false, inactive: false,
};

// The worst (most-actionable) status across a list — the feature/group rollup dot.
export function worstStatus(list: { status: SessionStatus }[]): SessionStatus {
  let best: SessionStatus = 'inactive';
  for (const s of list) if (STATUS_RANK[s.status] > STATUS_RANK[best]) best = s.status;
  return best;
}

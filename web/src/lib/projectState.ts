// Derived "disabled project" / "view-only session" state (spec §7). A regular feature's
// `projects` mirrors its ACTIVE (pinned) set; a project a session still lives in but that's no
// longer in that set was REMOVED via the projects modal — its lane is shown DISABLED and its
// sessions are VIEW-ONLY (read-only terminals). 'untracked' (the adhoc catch-all) has no pinned
// set, so its lanes are never disabled. All derived client-side — no backend flag.
import type { Feature, SessionSummary } from '../types';

// Is this project lane disabled within `feature`? (Lanes only exist for active ∪ session-psegs,
// so a non-active lane is always one kept alive by sessions = a removed project.)
export function isProjectDisabled(feature: Feature | undefined | null, pseg: string): boolean {
  if (!feature || feature.id === 'untracked') return false;
  return !(feature.projects ?? []).includes(pseg);
}

// View-only state for a session: true when its project is disabled in its feature, with a label
// for the "View only — …" terminal banner.
export function sessionViewOnly(
  session: SessionSummary,
  features: Feature[],
): { readOnly: boolean; label?: string } {
  const f = features.find((x) => x.id === session.feature);
  if (!isProjectDisabled(f, session.project)) return { readOnly: false };
  return { readOnly: true, label: `“${session.projectName || session.project}” was removed from this feature` };
}

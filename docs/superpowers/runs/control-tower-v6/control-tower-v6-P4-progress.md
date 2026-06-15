# P4 — §7a/§7b Memory routing prompts + session self-awareness primer — progress

## Summary
Delivers the v6 memory-routing prompt rework (§7a), the setting-gated session self-awareness
primer (§7b), the §2c two-phase "refined rename" instruction, the up-front registration of all v6
setting-key defaults in `settings.js#defaults()`, and the wired `selfAwareness` Settings knob.
**State: DONE.** Spec review SPEC_OK (1 attempt); code review CODE_OK (2 attempts — one must-fix in
`remember.md` found and resolved). Narrow verify green. e2e specs written, NOT run (deferred to the
wave gate per isolation). NOT committed.

## Files changed (all in-lane + the explicitly-granted e2e specs)
- `lib/vault/context.js` — rewrote `PREAMBLE` (§7a routing: preferences/project/feature only,
  default feature, never-two-scopes, skip-ephemeral; §2c two-phase refined rename). Added a
  `selfAwareness`-gated self-awareness primer `parts.push(...)` after the perTurnCapture push,
  before the pending/digest layers.
- `lib/vault/settings.js` — `defaults()` now seeds the six v6 keys: `selfAwareness:true`,
  `railHoverDelayMs:400`, `railExpandPinned:false`, `minTerminalCols:60`,
  `panelOverlayPastMin:true`, `reduceTransparency:false`. `theme` default unchanged (`slate-dark`).
- `commands/remember.md` — rewritten: scopes `preferences|project|feature`, default feature,
  Tower branding, `session` scope removed. `preferences` first-word routes to `propose_preference`
  (not `remember`, whose enum is feature/project only).
- `web/src/pages/SettingsPage.tsx` — added a `wired:true` `selfAwareness` bool knob to the Memory
  category (PATCH /api/settings) + an honesty doc-comment line.
- `test/e2e/memory-injection.spec.js` — test 7 re-keyed to new PREAMBLE language (`Capture once per
  turn`, `never write the same fact to two scopes`) + primer presence; **new test 8b** asserts the
  primer is injected by default and omitted when `selfAwareness` off (keyed on primer-unique
  `## about this workspace (Agent Tower)` / `list_siblings` / `open_picker`).
- `test/e2e/settings.spec.js` — re-keyed the perTurnCapture-off assertion to the PREAMBLE-unique
  phrase `Name your session` (the old `remember(scope` token is now also in the still-injected
  primer); extended the UI test to toggle the wired `selfAwareness` knob.

## Work log
- [P4] Read plan + spec §7a/§7b/§2c; read all 4 lane files + the memory/settings e2e specs.
- [P4] advisor: flagged the gate-test token-collision (primer shares `remember(scope` with the
  PREAMBLE; the `perTurnCapture`-off settings test would fail). Adopted: gate tests key on
  block-UNIQUE phrases.
- [P4] Implemented Tasks 1–4. Narrow verify: node require ok; defaults shape ok; functional smoke
  of `buildSessionStartContext` confirmed gating + ordering (primer after PREAMBLE, before digests).
- [P4] Spec review (fresh sub-agent) → SPEC_OK.
- [P4] Code review (fresh sub-agent) → CODE_ISSUES: `remember.md` line-13 listed `preferences` as a
  `remember` scope hint, but `remember`'s enum is `['feature','project']` only. Fixed: `preferences`
  first-word now routes to `propose_preference`. Re-review (fresh) → CODE_OK.
- [P4] e2e specs written (not run — wave gate runs the suite).

> Live dashboard data comes from `P4-status.json` (updated via `update-status.mjs`); this `.md` is
> the human work log + REVIEW-ME audit trail.

## REVIEW-ME — decisions made without you
- [P4] **settings.js defaults shape.** Seeded all six v6 keys as flat top-level entries in the
  `defaults()` return object, matching the existing one-key-per-line + trailing `// comment` style
  (the same way `perTurnCapture` is defaulted). `settings.js` is free-form (`getSetting(key,
  fallback)`), so no allowlist/schema needed updating — `getAllSettings()` is just
  `{...defaults(), ...readFile()}`. Grouped `railHover*`/`*Terminal*`/`panelOverlay*` near the
  rail/layout knobs and `reduceTransparency` next to `theme`. `theme` left at `slate-dark` (P15
  flips it later). Decided: register all six now so P11/P12/P15 stay UI-only and never touch
  `settings.js` out-of-lane. Why: the plan explicitly mandates up-front registration.
- [P4] **`preferences` first-word → `propose_preference` (code-review fix).** The plan's rewrite of
  `remember.md` left a contradiction: a `preferences` scope hint can't go to `remember` (enum is
  feature/project). Decided: route a `preferences` first word to `propose_preference` and state the
  `remember` enum inline. Why: matches the MCP tool contract + the PREAMBLE's "preferences usually
  surfaced via `propose_preference`". Ruled out: adding `preferences` to the `remember` enum — out
  of lane (`mcp/tower-mcp.js`) and contradicts the spec's preference-proposal model.
- [P4] **Gate-test discriminators.** The new primer shares `remember`/`recall`/`rename` tokens with
  the PREAMBLE, so the two existing gate tests (perTurnCapture-off in settings.spec; the no-session
  assertion) had to be re-keyed onto block-unique phrases: PREAMBLE→`Name your session` /
  `Capture once per turn` / `never write the same fact to two scopes`; primer→`about this
  workspace` / `list_siblings` / `open_picker`. Why: a shared-token assertion would pass/fail
  spuriously. (Surfaced by the advisor before writing.)
- [P4] **§2c refined rename is agent-driven** (no server-side turn counter) — consistent with how
  P3 left the rename path; the PREAMBLE instruction says "after roughly three exchanges … only if
  the current name still looks auto-generated."

## Open / blocked
- None. e2e suite intentionally NOT run (parallel Wave 3 — orchestrator runs the full gate +
  commits at the wave boundary). Specs added/changed: see Files changed above.

# P4 — §7a/§7b Memory routing prompts + session self-awareness primer — Implementation Plan

> **For the plan-lead (wave-execution):** **NO TDD — implement → verify.** **Parallel Wave 3** —
> verify your own files only, do NOT run whole-project typecheck/full suite, do NOT commit (orchestrator
> commits at the wave boundary). Post-P1 names are `TOWER_*` / `tower-*` / `mcp__tower__*`.

**Goal:** Make the SessionStart memory guidance crisp and mutually consistent (no dead `session`
scope), add a short "what is the Tower / what can I call" self-awareness primer (setting-gated), and
add the §2c standing "refined rename after ~3 turns" instruction.

**Architecture:** All three are SessionStart-context text changes in `lib/vault/context.js`'s
`PREAMBLE` + a new self-awareness block in `buildSessionStartContext`, mirrored in the user-facing
`commands/remember.md`. A new `selfAwareness` setting (default on) gates the primer, alongside the
existing `perTurnCapture` gate. No transport changes.

**Tech Stack:** CommonJS lib, Markdown command, React settings page.

## Files
- Modify: `lib/vault/context.js` (PREAMBLE + self-awareness block)
- Modify: `commands/remember.md`
- Modify: `lib/vault/settings.js` (add `selfAwareness` default)
- Modify: `web/src/pages/SettingsPage.tsx` (Memory category: wire `selfAwareness` knob)

---

### Task 1: Rewrite the PREAMBLE (§7a routing + §2c refined rename)
**Files:** Modify `lib/vault/context.js:39-49`.

- [ ] **Step 1: Replace `PREAMBLE`** with crisp scope routing (preferences/project/feature only;
  default feature; never both; skip ephemeral) + the two-phase rename instruction. Use **Tower**
  branding (not "Fleet"):
```js
const PREAMBLE = `# Tower memory & self-awareness

**Capture once per turn.** After each exchange, call \`remember(scope, line)\` exactly once with the
single most salient *durable* fact — then stop. Skip turns with nothing durable (no ephemeral/transient
state, no restating the obvious).

Scope routing — pick exactly one, **never write the same fact to two scopes**:
- \`preferences\` — true across ALL projects (your working style, conventions you always want). Usually
  surfaced via \`propose_preference\`, not written directly.
- \`project\` — true of the WHOLE repo: architecture invariants, conventions, build/test commands,
  repo-wide gotchas. Reusable across every feature in the repo.
- \`feature\` — this work-thread's decisions, current state, what was tried and why. **Default here.**

Choose \`project\` only when the fact is clearly repo-wide; otherwise \`feature\`. You also have
\`recall(scope, query)\` to look things up.

**Name your session (two phases).** (1) A useful label appears automatically on your first prompt.
(2) After roughly three exchanges, once you understand the work, call \`rename(name)\` ONCE with a
concise <=5-word title **only if the current name still looks auto-generated** — never override a name
you or the user set deliberately.`;
```
- [ ] **Step 2: Verify** the file still `require()`s (no syntax error):
  `node -e "require('./lib/vault/context.js'); console.log('ok')"` → prints `ok`.

### Task 2: Self-awareness primer block (§7b), setting-gated
**Files:** Modify `lib/vault/context.js` (`buildSessionStartContext`), `lib/vault/settings.js`.

- [ ] **Step 1:** Register **all v6 setting-key defaults up front** in `lib/vault/settings.js#defaults()`
  (so later waves stay UI-only and never edit `settings.js` out-of-lane). `settings.js` is free-form
  (`getSetting(key, fallback)`), so these just seed `getAllSettings()`:
  - `selfAwareness: true` (this plan, §7b)
  - `railHoverDelayMs: 400`, `railExpandPinned: false` (P11, §5b)
  - `minTerminalCols: 60`, `panelOverlayPastMin: true` (P11/P12, §5f)
  - `reduceTransparency: false` (P15, §6e)
  Do NOT change the existing `theme` default here (P15 flips it to `aurora-solid`). Follow the existing
  default-settings pattern (the same way `perTurnCapture` is defaulted).
- [ ] **Step 2:** In `buildSessionStartContext`, after the `perTurnCapture` push (~L63), add a short,
  token-frugal primer gated by the setting:
```js
if (getSetting('selfAwareness', true)) parts.push(`## about this workspace (Agent Tower)
You run inside **Agent Tower** — a vault of *features* (work-threads) and *projects* (repos) with
3-layer running-log memory (preferences → project → feature). You can call these MCP tools:
\`recall(scope, query)\`, \`list_siblings()\`, \`remember(scope, line)\`, \`rename(name)\`,
\`open_picker(kind)\`, \`propose_preference(line)\`. To answer "what is this / what features exist /
what can it do", actually CALL \`recall\`/\`list_siblings\` — don't guess.`);
```
  (Keep it short — token budget. Place it before the digest layers so it reads as orientation.)
- [ ] **Step 3: Verify** assembly runs: `node -e "const c=require('./lib/vault/context.js'); console.log(typeof c.buildSessionStartContext)"` → `function`.

### Task 3: `commands/remember.md` — consistency (drop the dead session scope)
**Files:** Modify `commands/remember.md`.

- [ ] **Step 1:** Rewrite so the scope hints and routing **match the PREAMBLE exactly**: allowed scopes
  are `preferences | project | feature` (remove `session`). Default to **feature**; promote to
  `project` only when repo-wide; preferences usually via `propose_preference`. Keep the "state the fact,
  why it matters, trigger" guidance; keep "do not capture transient/obvious." Update branding to Tower.
- [ ] **Step 2: Verify** there is no remaining `session` scope reference:
  `grep -n "session" commands/remember.md` → no scope-hint usages remain.

### Task 4: Wire the `selfAwareness` knob in Settings
**Files:** Modify `web/src/pages/SettingsPage.tsx`.

- [ ] **Step 1:** In the **Memory** category knob list (~L16-44), add a **wired** `selfAwareness`
  toggle ("Inject a short self-awareness primer at session start") next to `perTurnCapture`, using the
  same wired-control pattern (PATCH `/api/settings`). Default reflects the server default (on).
- [ ] **Step 2: Verify** the web typecheck: `(cd web && npx tsc -p tsconfig.json --noEmit)` → clean.

## Acceptance (orchestrator runs the suite)
- `memory-injection` / `memory-running-log` specs: SessionStart context contains the new routing
  language and (when `selfAwareness` on) the primer; toggling the setting off omits the primer.
- `remember.md` references only `preferences|project|feature`.

## REVIEW-ME guidance
- The §2c "refined rename" is agent-driven (no server turn counter) — consistent with how P3 left it.
- If `lib/vault/settings.js` defaults live as a list/object, match its exact shape; flag if the
  settings schema is validated elsewhere (e.g. a known-keys allowlist) and update that too.

## Self-review
- PREAMBLE and remember.md are mutually consistent; no `session` scope anywhere; self-awareness primer
  is short + gated; rename guidance is two-phase; branding is Tower.

# P15 — Theming: token system + Aurora Solid + Slate Pro (§6)

**Status:** implementing
**Plan:** Make every visual value a CSS custom property; ship **Aurora Solid** as the default theme,
register **Slate Pro** as the calm alternate; switch via `data-theme` on `<html>`; Settings switcher;
§6d 6-state status glow; §6c glass/elevation/motion with §6e guardrails. SKIP e2e; do NOT commit
(orchestrator does the final render-smoke + commit).

## Approach (decided)

- **Same token NAMES, re-pointed per theme.** The codebase is already token-disciplined: Tailwind
  maps `bg-0/1/2`, `text-1/2/3`, `border-1/2`, `accent*`, `ok/warn/err` → `var(--…)`. So a theme is
  just a re-point of those same variables under `:root[data-theme="…"]`. Aurora Solid is the
  default block; Slate Pro is the second block (the calm alternate, authored from its ref). **Zero
  component edits** for the bulk of the restyle — Task 3's "className pass" is therefore minimal.
- **New tokens (author-once):** `--status-{needs-you,working,new,idle,error,inactive}` (§6d),
  `--status-glow-*`-free (glow is composed inline as `0 0 8px <color>` per existing
  STATUS_GLOW table), `--overlay-bg` + `--overlay-blur` (glass discipline as a token),
  `--scrim-bg` + `--scrim-blur`, elevation `--shadow-card/--shadow-overlay/--shadow-modal`,
  `--accent-glow`, the backdrop gradient `--app-backdrop`, the active-row gradient
  `--row-active-bg` + `--row-active-bar`, the primary-button gradient `--btn-primary-bg` +
  `--btn-primary-fg`, and motion durations `--motion-modal/--motion-drawer/--motion-panel`.
- **Glass as utility classes** (`index.css`): `.glass-bar`, `.glass-overlay`, `.glass-modal`,
  `.glass-scrim` read `--overlay-bg`/`--overlay-blur` (+ scrim tokens). Slate Pro sets
  `--overlay-blur:0` and opaque `--overlay-bg`, so it opts out with no markup change. A
  `@supports not (backdrop-filter: blur(1px))` fallback makes the bg fully opaque. A
  `[data-reduce-transparency="true"]` attribute on `<html>` (driven by the new
  `reduceTransparency` setting) forces opaque + blur 0 too.
- **Default `data-theme` location:** set in `web/index.html` on `<html data-theme="aurora-solid">`
  AND a tiny pre-paint inline script that reads `localStorage['tower.theme']` (+
  `tower.reduceTransparency`) and re-stamps before first paint → **no FOUC / no theme flash**. The
  React side (App settings load + SettingsPage save) keeps `<html>` + localStorage in sync with
  the server's persisted `theme`/`reduceTransparency` settings.
- **Terminal stays SOLID.** Aurora's terminal well is `#070b16`; Terminal.tsx's xterm `theme` block
  is JS (xterm can't read CSS vars), so it's swapped to the Aurora terminal colors. The terminal
  layer NEVER gets glass (invariant) — only the floating chrome does.
- **Status palette → tokens.** `web/src/lib/status.ts` already emits
  `var(--status-*, <fallback>)`; once tokens.css defines `--status-*`, the token wins. The needs-you
  (#ff6196 pink) vs error (#ff9b5a orange) hues are deliberately distinct (§6d).

## Verification (Step 1)

- `npm run typecheck` (server) → **green** (exit 0).
- `cd web && npx tsc -p tsconfig.json --noEmit` → **green** (exit 0).
- `npm run build` → **green**; built CSS contains both `[data-theme=aurora-solid]` and
  `[data-theme=slate-pro]` selectors, the glass utilities (`.glass-bar/.glass-overlay/
  .glass-scrim`), `.status-pulse`, `prefers-reduced-motion`, `data-reduce-transparency`, and
  the Aurora (`#8a9bff`, `#ff6196`, `#5ad6ff`…) + Slate Pro (`#6e8bff`, `#e5618a`) values.
  Built `index.html` carries `data-theme="aurora-solid"` + the pre-paint script.
- **Invariants verified by diff:** zero `data-testid` additions/removals; zero
  `term-hidden`/visibility/`display:`/attach changes (Terminal.tsx changed ONLY its xterm
  `theme` color values — terminal mount/visibility behavior untouched). Hooks order in
  SettingsPage unchanged (the new `save` special-casing is in a plain handler, not a hook; no
  new hooks added; the theme apply lives in `save()` + App's existing settings effect).

## Token names defined (author-once — a new theme = author these under a new `[data-theme]`)

Theme-invariant (`:root`): `--font-ui`, `--font-mono`, `--radius`, `--radius-sm`, `--radius-md`,
`--gap`, `--motion-modal`, `--motion-drawer`, `--motion-panel`, `--ease-out`.

Per-theme (`:root[data-theme="…"]`): `--bg-0/1/2`, `--surface`, `--bg-terminal`,
`--text-1/2/3`, `--border-1/2`, `--hairline`, `--accent`, `--accent-soft`, `--accent-bg`,
`--accent-text`, `--accent-glow`, `--app-backdrop`, `--row-active-bg`, `--row-active-bar`,
`--btn-primary-bg`, `--btn-primary-fg`, `--status-needs-you`, `--status-working`,
`--status-new`, `--status-idle`, `--status-error`, `--status-inactive`, `--ok`, `--warn`,
`--err`, `--shadow-card`, `--shadow-overlay`, `--shadow-modal`, `--overlay-bg`,
`--overlay-blur`, `--topbar-bg`, `--topbar-blur`, `--scrim-bg`, `--scrim-blur`.

## Spec review (Step 2) — attempt 1

Fresh general-purpose reviewer (independent). Verdict: largely faithful + high-quality; all §6b
hex values, §6d status palette, Slate Pro set, §6c glass discipline, §6e guardrails, and both
hard invariants confirmed correct. **Two issues found + FIXED:**

1. **MISMATCH (blocking):** `lib/vault/settings.js:34` still defaulted `theme: 'slate-dark'` — an
   invalid value (not a registered theme), so a fresh vault persisted a theme matching no
   `<select>` option. **Fixed** → `theme: 'aurora-solid'` (§6a default). Confirmed no `slate-dark`
   survives anywhere in src/lib/server.
2. **MISSING (consistency):** `SessionMenuBar.tsx` — the git-diff drawer (scrim `bg-black/50`,
   panel `bg-bg-1 shadow-2xl`) and the actions dropdown (`bg-bg-1 shadow-xl`) were not swept in
   the glass pass, leaving two floating layers inconsistent with §6c + the ref's ⑩ glass git-diff
   drawer. **Fixed** → both now use `glass-overlay`/`glass-scrim` + `shadow-overlay` +
   `border-hairline` + the shared motion, matching ArtifactDrawer/NeedsYouDrawer/ContextMenu.
   (No testid/structure change — `diff-drawer`, `session-menu`, `menu-*` testids intact.)

Re-verified after fixes: server typecheck + web tsc + build all green.

## Code review (Step 3) — fresh reviewer

Verdict: **CODE_OK** (ship it). No must-fix bugs. Both hard invariants re-confirmed (zero testid
changes; Terminal.tsx changes only the xterm color object; no glass on terminal layers). Hooks
order clean in App.tsx + SettingsPage.tsx (the React #310 risk) — the theme-apply is a plain
top-level effect / a plain call in `save()`, never a conditional/after-return hook. Pre-paint
script safe (try/catch, gates on the two valid names, default already on `<html>`). No
`tower:settings` event loop. reduce-transparency specificity sound. Verified in the built CSS that
`border-border-hairline`, `shadow-overlay`, `animate-modalIn`, `@keyframes modalIn/statusPulse` all
generate.

**One NIT (resolved):** the reviewer flagged `.active-row`, `.btn-primary`, and the `surface`
Tailwind key as having ZERO consumers (§6b scaffolding not yet wired). Rather than drop them, I
**wired them into the §6b treatments they were authored for** (in scope — Task 2/§6b explicitly
calls for the active-row gradient + accent bar and the primary-button gradient):
- `.active-row` → the active session row in `SessionColumn.tsx` (was `bg-bg-2`; now the §6b tinted
  gradient + inset 3px accent bar).
- `bg-surface` + `shadow-card` + hover-lift → `ArtifactCard.tsx` (the canonical card — also
  realizes §6c "cards lift on hover": `-translate-y-0.5` + `shadow-overlay` + accent border).
- `.btn-primary` → the TopBar "Add repo" CTA (the ref's `＋ Add repo` primary gradient button).
Re-verified: web tsc + build green; all four formerly-dead classes now generate AND are consumed.
(No testid/structure change — pure className swaps.)

## REVIEW-ME

- **data-theme default location.** Chosen: `web/index.html` `<html data-theme="aurora-solid">`
  PLUS a tiny pre-paint inline `<script>` that re-stamps from `localStorage['tower.theme']`/
  `['tower.reduceTransparency']` before first paint. *Why:* the plan allowed index.html OR
  main.tsx; index.html wins because main.tsx runs after first paint → a non-default theme would
  flash Aurora (FOUC). The script is `try/catch`-wrapped so locked-down storage never blanks the
  page. The server's `settings.json` is still the durable source — App's settings load
  (`applyThemeSettings`) re-stamps `<html>` on boot + on every `tower:settings` broadcast;
  localStorage is just the fast pre-paint cache. *Ruled out:* applying only in React (FOUC);
  a server-rendered class (no SSR here).

- **Same token NAMES re-pointed per theme (vs new names).** Kept `--bg-0/1/2`, `--text-*`,
  `--border-*`, `--accent*`, `--ok/warn/err` identical to the prior Slate set so the existing
  Tailwind mapping + every `bg-1`/`text-2`/… className resolves per-theme with **zero component
  edits**. Added NEW names only for genuinely-new concepts (`--surface`, `--status-*`,
  overlay/scrim/elevation/motion/gradient tokens). *Ruled out:* a fresh `--color-*` namespace
  (would force a mass className rewrite — out of scope, and risks testids/structure).

- **Glass as utility classes driven by overlay tokens.** `.glass-bar/.glass-overlay/.glass-scrim`
  read `--overlay-bg`/`--overlay-blur` (+ topbar/scrim variants). Slate Pro sets
  `--overlay-blur:0` + opaque `--overlay-bg`, so it **opts out of glass with no markup change**
  (the discipline is a token, per §6a). Applied to the floating layers ONLY: top bar (barely
  glass), Modal, ContextMenu, CommandPalette, ArtifactDrawer, NeedsYouDrawer, the rail-hover
  scrim. *Why classes not inline styles:* one place to tune, and the §6e guardrails
  (`@supports not backdrop-filter`, `prefers-reduced-motion`, `[data-reduce-transparency]`)
  apply uniformly.

- **§6c "never glass behind text-dense content" — the §5f overlay panel.** The push-then-overlay
  right panel (App.tsx) previously used `bg-bg-1/90 backdrop-blur-md` — that was glass behind
  text-dense Artifacts/Notes/Memory content, which §6c forbids. **Re-routed to SOLID**
  (`bg-bg-1` + `shadow-overlay` token) so the depth comes from the seam shadow, not glass.
  *This is the one place I changed a className beyond a pure token swap — and it makes the impl
  MORE spec-compliant, not less.* (Confirmed: no testid/structure change — only the className.)

- **Terminal stays solid + theme-invariant.** xterm renders to canvas and can't read CSS vars,
  so Terminal.tsx's JS `theme` block is swapped to the Aurora well colors (`#070b16` bg). The
  terminal NEVER gets glass (invariant). It's deliberately theme-invariant (a deep dark well
  legible in any theme) — Slate Pro's terminal well is also a deep dark, so one literal serves
  both acceptably; a per-theme terminal palette would need a JS theme map (out of scope, not
  requested).

- **Status glow + working pulse (§6d/§6e).** `STATUS_VAR` (lib/status.ts, P3) already emitted
  `var(--status-*, fallback)`; tokens.css now DEFINES `--status-*`, so the token wins. Bumped the
  dot glow from `0 0 4px` → `0 0 8px` (the §6d/ref value) in SessionColumn + Rail. Swapped the
  working-dot animation from Tailwind `animate-pulse` → `.status-pulse` so the §6e
  `prefers-reduced-motion` guardrail actually disables it (Tailwind's `animate-pulse` is NOT
  killed by reduced-motion; my `.status-pulse` rule is). needs-you (#ff6196 pink) is hue-distinct
  from error (#ff9b5a orange) per §6d.

- **Contrast on glass (§6e).** Aurora overlay bg `rgba(20,24,54,.80)` composited over the dark
  backdrop yields a near-`#15182f` effective surface; the text ramp `#e9ecff`/`#aab0d8` on it
  exceeds WCAG AA for body. The `@supports not (backdrop-filter)` fallback swaps the overlay bg
  to the **fully-opaque** `--bg-1` so text never lands on a translucent-only surface where blur
  isn't doing its legibility work. The `reduceTransparency` setting forces the same opaque path.

- **graphElements.ts / FileIcon fallbacks re-pointed to Aurora.** Headless fallback literals
  (used only when `getComputedStyle` can't resolve a var) updated Slate→Aurora so headless graph
  renders stay on-family; the live path reads the active theme's vars so a swap flows through.
  *Per-extension FileIcon colors (`#3178c6` ts, …) were LEFT as-is* — those are VS Code-style
  file-TYPE identity colors (§8f), not theme chrome; routing them through tokens would be wrong.

- **No e2e (per session directive).** `slate-theme.spec.js` and friends still assert old Slate
  tokens and would need updating to Aurora — that's the deferred e2e concern. Build + both
  typechecks are the gate this session; the orchestrator runs the final headless render-smoke.

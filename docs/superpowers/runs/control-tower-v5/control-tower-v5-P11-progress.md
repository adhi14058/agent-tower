# P11 — Theme 4a Settings page — PROGRESS

Status: DONE (both tasks built + green).

## Tasks
- [x] Task 1: Settings store + REST + the perTurnCapture live knob
- [x] Task 2: Settings page + Rail wiring

## Files touched (all in lane)
- `lib/vault/settings.js` (new) — `getAllSettings`/`getSetting`/`patchSettings`/`defaults` over `VAULT_ROOT/settings.json`, atomic via `lib/vault/atomic.js#atomicWrite`.
- `server/routes/settings.ts` (new) — `GET/PATCH /api/settings`.
- `server/index.ts` — additive import + `app.use(makeSettingsRouter(deps))`.
- `lib/vault/context.js` — preamble push gated on `getSetting('perTurnCapture', true)`.
- `web/src/pages/SettingsPage.tsx` (new) — category nav + knob list; `wired`/`soon` gating.
- `web/src/types.ts` — added `'settings'` to the closed `GlobalViewKey` union.
- `web/src/App.tsx` — import SettingsPage; `onSettings` -> `{kind:'global',key:'settings'}`; `case 'settings'` in `renderOverlay()`.
- `test/e2e/settings.spec.js` (new) — 2 tests.

Rail.tsx: NO edit needed — `data-testid="rail-settings"` already calls `onSettings`.

## Verification
- `npm run typecheck` (server): PASS.
- `(cd web && npx tsc -p tsconfig.json --noEmit)`: PASS.
- `npm run build`: PASS (built public/).
- `npx playwright test test/e2e/settings.spec.js`: 2 passed.

## Commits
- Task 1: `8f81713` feat(settings): vault/settings.json store + GET/PATCH /api/settings; perTurnCapture gates the preamble (#13)
- Task 2: (see git log) feat(web): Settings page (categorized knobs) + gear opens it instead of Home (#13)

## REVIEW-ME

### Which knobs are `wired` vs `soon`
- `wired:true` (interactive control):
  - `perTurnCapture` — REAL consumer: `lib/vault/context.js` gates the SessionStart remember/rename preamble on `getSetting('perTurnCapture', true)` (this plan). Genuinely live.
  - `aiAutoRename` — rendered interactive ONLY so the page test can flip it (`knob-aiAutoRename` -> PATCH persists). Its REAL consumer is the first-Stop auto-rename heuristic in `server/registry.ts`, which is OUT OF LANE for P11 and currently does NOT read the setting. So `aiAutoRename` is saved-but-inert until a follow-on wires registry.ts to `getSetting('aiAutoRename', true)`. This is the one compromise the task author explicitly authorized; flagged, not "fixed".
- `soon` (disabled `knob-<key>-soon` badge, no control): every other knob —
  `cmd`, `autoTrackAddedDirs`, `railHoverExpand`, `crossProjectSharing`, `consolidateThreshold`,
  `nightlyConsolidate`, `opsCap`, `failedOpsToNeedsYou`, `nightlyRebuildGraph`, `thumbnails`,
  `liveServer`, `newArtifactAutoOpen`, `theme`, `terminalFontSize`, `density`.
  Each is in `defaults()` and persists if PATCHed directly, but no consumer reads it yet, so the
  page shows `soon` (keeps #13 honest — every visible toggle does something).

### context.js gate location
`buildSessionStartContext` (lib/vault/context.js): changed `const parts = [PREAMBLE];` to
`const parts = []; if (getSetting('perTurnCapture', true)) parts.push(PREAMBLE);` (~line 58).
The defensive `if (!session) return PREAMBLE;` early-return (line 55) is left as-is — the transcript
route 404s on a missing session so it never hits that path; not test-relevant.

### AppView union handling
`GlobalViewKey` is a CLOSED union — added `'settings'` (additive). `renderOverlay()` has a `default`
arm, so an explicit `case 'settings': return <SettingsPage />;` was required (without it 'settings'
would fall through to `# settings`). `showOverlay` already covers `kind:'global'`, so the overlay
wrapper renders `data-testid="global-settings"` with SettingsPage inside — no extra wiring.

### Out-of-lane needs discovered (flagged, NOT edited)
- Wiring the `soon` knobs to their real consumers is follow-on work touching files outside this lane
  (e.g. `server/registry.ts` for `aiAutoRename`, `lib/artifacts/thumbnail*.js` for `thumbnails`,
  `server/ops/register.ts` / `lib/ops/*` for `opsCap`, `lib/projects.js` for `autoTrackAddedDirs`,
  Rail.tsx for `railHoverExpand`). None done here. The store + `getSetting()` is the contract each
  follow-on reads; no schema change needed to wire them.

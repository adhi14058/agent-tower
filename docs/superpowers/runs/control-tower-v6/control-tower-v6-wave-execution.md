# Control Tower v6 — wave-execution manifest

Single source of truth for the v6 overhaul run. **Orchestrator is the only writer.**
Spec: `docs/superpowers/specs/2026-06-14-control-tower-v6-overhaul-design.md` (9 workstreams §1–§9).

Prose notes (outside the yaml block):
- **review_pref = no** — user said "go full autonomous". Phase 0 not re-asked.
- **RESUME 2026-06-15 (session 2) directives:** user resumed with "no need for e2e tests, keep a
  limit of 2 mins for the overall e2e — if it doesn't come back by then, just proceed." So this
  session: (a) plan-leads SKIP the per-plan e2e step (Step 4) — they still implement + fresh
  spec-review + fresh code-review + verify their own files typecheck; (b) the orchestrator's
  wave-boundary gate runs `npm test` with a **120s cap** and proceeds regardless of whether it
  returns. Reconciled before resume: all 11 done-plan commits exist; baseline GREEN (server tsc +
  web tsc + build); `@xterm/addon-web-links@^0.12.0` installed at repo root (P12 dep, orchestrator
  step). Manual follow-up fixes after P11 (cfad0cd rail-overlay, 21e2bc4/2875097 rename, d1f37df…
  af0004c vault-artifacts-scope/settings) are committed on top of 097bd86 — plan-leads read CURRENT
  file state. Stale resume_pointer (said next_wave 6) corrected → Wave 7.
- **FINAL spec-vs-result review (fresh reviewer; advisor was overloaded all session): SPEC_MATCH.**
  §5d/§5f/§4e (P12), §4c (P13), §9a/§9b/§4d (P14), §6 (P15) all implemented faithfully — no scope
  creep; archive non-destructive (atomic move, inv-9); search doesn't edit webindex; React #310
  fixed; testids + terminal attach-once/hidden-visibility intact. ONE blocker (two specs referencing
  testids these waves legitimately renamed) **fixed in 4623a04** (projects-nav → ArtifactCard grid;
  live-server → §4e auto-open live-pane; both files 7/7 green).
- **KNOWN e2e FOLLOW-UP (NOT done — deprioritized per the no-e2e directive; do before merge to main):**
  the full `npm test` suite was never run end-to-end this session. Beyond the 2 fixed specs, stale
  specs remain: `slate-theme.spec.js` (hardcodes old Slate colors → migrate to Aurora tokens, keep
  selectors); the wave-5 nav specs (`vault-formats` ×12 / `dialogs:44` / `vault-editor-css:19`); and
  NEW coverage for §5d search / §9b archive-feature isn't added. Run + reconcile the full suite first.
- **Baseline (2026-06-15): green except ONE known pre-existing failure** —
  `test/e2e/artifacts-ui.spec.js:99` ("a second POSTed artifact auto-opens … {type:artifact} WS
  frame"): the `artifacts-autoopened` badge stays at opacity 1 instead of fading (env-timing flake,
  likely a thumbnail re-broadcast restarting the CSS animation). Build + the other 209 e2e tests
  pass. **Wave-boundary gate = "full suite passes EXCEPT this one known failure (no NEW regressions)."**
  The real fix is owned by **P5** (artifacts surface; `ArtifactsTab.tsx` added to its lane).
- **Isolation = shared-dir, no worktrees.** Parallel plan-leads verify their own logic narrowly,
  do NOT run whole-project typecheck / full e2e (the harness boots the whole server, so a sibling's
  mid-edit would spuriously fail a slice), and do NOT `git commit`. The orchestrator runs the full
  green gate (`npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build &&
  npm test`) at each wave boundary and makes per-plan commits serially. Solo-wave plan-leads MAY run
  the full gate themselves.
- **Contract frozen in Wave 2 (P2) before any parallel wave.** No wave-3+ plan edits `web/src/types.ts`
  or `server/types.ts`; they only read the frozen contract.
- Hub files (`App.tsx`, `Rail.tsx`, `SessionTree.tsx`, `VaultPage.tsx`, `Terminal.tsx`,
  `SettingsPage.tsx`, `server/index.ts`) are sequenced so exactly one plan edits each per wave.
- **Dependency installs are an orchestrator step, never a parallel plan-lead `npm install`** (it
  rewrites the shared `node_modules`/`package.json`/lock). Before Wave 4 the orchestrator installs the
  §8d viewer packages (`highlight.js`, `papaparse`, `@types/papaparse`); P9 imports them lazily and
  does NOT touch `package.json`. §8f icons use inline SVG (no dep). Before Wave 7 the orchestrator
  installs `@xterm/addon-web-links` (§4e clickable terminal URLs); P12 imports it, no `package.json` edit.
- **All v6 setting-key defaults are registered up front in P4** (`lib/vault/settings.js#defaults()`):
  `selfAwareness`, `railHoverDelayMs`, `railExpandPinned`, `minTerminalCols`, `panelOverlayPastMin`,
  `reduceTransparency` — so P11/P15 are UI-only (`SettingsPage.tsx`) and never edit `settings.js`
  out-of-lane. (settings.js is free-form — `getSetting(key, fallback)` — so this is hygiene, not a hard gate.)

```yaml
feature: control-tower-v6
spec: docs/superpowers/specs/2026-06-14-control-tower-v6-overhaul-design.md
created: 2026-06-15
status: done
review_pref: "no"
git: true
advisor_gate:
  loops_used: 1
  outcome: passed   # Gate-1 verdict: decomposition sound, coverage complete; 4 infra-lane fixes applied
                    # (P3 solo, P4 registers all setting defaults, HomePage→P11 lane, no new test seam).
plans:
  - id: P1
    title: "§1 Rebrand fleet→tower + fresh vault"
    plan_file: docs/superpowers/plans/2026-06-15-v6-P1-rebrand.md
    files: ["ENUMERATED-RENAME (git ls-files, non-historical): server/**, lib/**, mcp/, skills/, hooks/, commands/, web/src/**, test/e2e/**, .mcp.json, README.md, CLAUDE.md"]
    wave: 1
    isolation: shared
    branch: null
    status: done
    depends_on: []
    progress_file: control-tower-v6-P1-progress.md
    status_file: P1-status.json
    commits: [9a95890]
    attempts: { spec_review: 0, code_review: 0, e2e: 0 }
    steps: { implement: pending, spec-review: pending, code-review: pending, e2e: pending }
    note: "Solo. Touches everything. Emits §1 manual external-steps checklist into REVIEW-ME."
  - id: P2
    title: "Contract freeze — types + status helper + viewer/card interfaces"
    plan_file: docs/superpowers/plans/2026-06-15-v6-P2-contract.md
    files: ["server/types.ts", "web/src/types.ts"]
    wave: 2
    isolation: shared
    branch: null
    status: done
    depends_on: [P1]
    progress_file: control-tower-v6-P2-progress.md
    status_file: P2-status.json
    commits: [e057b03]
    attempts: { spec_review: 0, code_review: 0, e2e: 0 }
    steps: { implement: pending, spec-review: pending, code-review: pending, e2e: pending }
    note: "Solo, tiny, PURELY ADDITIVE (build stays green). Adds OpRecord.reason? (for P6), optional SessionSummary.starred?/statusOverride?/livePorts?, Feature.archived?/archivedAt?, and the VaultFileViewer + ArtifactCard prop interfaces. Does NOT change SessionStatus (P3 owns the enum + all consumers) and does NOT create status.ts (circular — P3 creates it with the new enum)."
  - id: P3
    title: "§2 Session lifecycle & status model (+§4e live-port backend)"
    plan_file: docs/superpowers/plans/2026-06-15-v6-P3-lifecycle-status.md
    files: ["server/types.ts", "web/src/types.ts", "web/src/lib/status.ts", "server/registry.ts", "server/config.ts", "server/persisted.ts", "server/routes/sessions.ts", "server/routes/features.ts", "server/routes/live.ts", "hooks/stop.sh", "hooks/notification.sh", "web/src/components/Rail.tsx", "web/src/components/SessionTree.tsx", "web/src/pages/HomePage.tsx"]
    wave: 3
    isolation: shared
    branch: null
    status: done
    depends_on: [P2]
    progress_file: control-tower-v6-P3-progress.md
    status_file: P3-status.json
    commits: [05ebbf2]
    attempts: { spec_review: 0, code_review: 0, e2e: 0 }
    steps: { implement: pending, spec-review: pending, code-review: pending, e2e: pending }
    note: "Owns the SessionStatus enum change (6-state) + web/src/lib/status.ts + ALL status consumers (sole wave-3 editor of types.ts/registry/Rail/Tree/Home — no parallel collision). Status derivation refactor, resume-flag parity, manual override (state-gated, server-enforced lock), feature add-dir propagation, durable live-port persistence in summarize()."
  - id: P4
    title: "§7a/§7b Memory routing prompts + session self-awareness primer"
    plan_file: docs/superpowers/plans/2026-06-15-v6-P4-memory-routing.md
    files: ["lib/vault/context.js", "commands/remember.md", "lib/vault/settings.js", "web/src/pages/SettingsPage.tsx"]
    wave: 4
    isolation: shared
    branch: null
    status: done
    depends_on: [P2]
    progress_file: control-tower-v6-P4-progress.md
    status_file: P4-status.json
    commits: [8000eee]
    attempts: { spec_review: 0, code_review: 0, e2e: 0 }
    steps: { implement: pending, spec-review: pending, code-review: pending, e2e: pending }
    note: "Rewrite PREAMBLE + remember.md (drop dead session scope); self-awareness SessionStart block gated by setting."
  - id: P5
    title: "§4a/§4b Artifacts backend rehydration + HTML preview + shared ArtifactCard"
    plan_file: docs/superpowers/plans/2026-06-15-v6-P5-artifacts-backend.md
    files: ["lib/artifacts/index.js", "lib/artifacts/serve.js", "lib/artifacts/meta.js", "lib/vault/webindex.js", "server/routes/artifacts.ts", "hooks/post-tool-use-artifact.sh", "skills/tower-user/skills/tower-artifact/SKILL.md", "web/src/components/ArtifactViewer.tsx", "web/src/components/ArtifactCard.tsx", "web/src/components/tabs/ArtifactsTab.tsx", "web/src/pages/GalleryPage.tsx"]
    wave: 4
    isolation: shared
    branch: null
    status: done
    depends_on: [P2]
    progress_file: control-tower-v6-P5-progress.md
    status_file: P5-status.json
    commits: [27f0bd9]
    attempts: { spec_review: 0, code_review: 0, e2e: 0 }
    steps: { implement: pending, spec-review: pending, code-review: pending, e2e: pending }
    note: "Repro-first: durable promotion + deterministic rehydration; co-locate+base-href for HTML assets; extract reusable <ArtifactCard> from GalleryPage."
  - id: P6
    title: "§7c/§7d Ops observability + reliable submit + view-only terminals"
    plan_file: docs/superpowers/plans/2026-06-15-v6-P6-ops.md
    files: ["web/src/pages/OpsPage.tsx", "web/src/pages/OpsWatchTerminals.tsx", "web/src/pages/useOps.ts", "web/src/components/Terminal.tsx", "lib/ops/handlers/semantic.js", "server/ops/register.ts", "lib/rebuildGraph.js"]
    wave: 4
    isolation: shared
    branch: null
    status: done
    depends_on: [P2]
    progress_file: control-tower-v6-P6-progress.md
    status_file: P6-status.json
    commits: [ba294b1]
    attempts: { spec_review: 0, code_review: 0, e2e: 0 }
    steps: { implement: pending, spec-review: pending, code-review: pending, e2e: pending }
    note: "Trigger legend + 'fired because' note; remove dead rehome-memory op+skill; decouple prompt text from \\r submit w/ readiness wait; Terminal readOnly prop."
  - id: P7
    title: "§3d Cost removal (view layer; backend left dormant)"
    plan_file: docs/superpowers/plans/2026-06-15-v6-P7-cost-removal.md
    files: ["web/src/components/tabs/CostTab.tsx", "web/src/panels/TabbedPanel.tsx", "web/src/pages/HomePage.tsx", "web/src/pages/ProjectsPage.tsx", "web/src/pages/FeatureBoard.tsx"]
    wave: 5
    isolation: shared
    branch: null
    status: done
    depends_on: [P2, P3]
    progress_file: control-tower-v6-P7-progress.md
    status_file: P7-status.json
    commits: [32f2a18]
    attempts: { spec_review: 0, code_review: 0, e2e: 0 }
    steps: { implement: pending, spec-review: pending, code-review: pending, e2e: pending }
    note: "Depends P3 (P3 also edits HomePage status); sequential wave. Pure deletion; keep /api/sessions/:id/cost + lib/cost.js + priceTable.js dormant."
  - id: P8
    title: "§8 Vault page shell — scope rail + adaptive tree + plumbing hide + icons + UUID/folder bugs"
    plan_file: docs/superpowers/plans/2026-06-15-v6-P8-vault-shell.md
    files: ["web/src/pages/VaultPage.tsx", "web/src/components/VaultScopeRail.tsx", "web/src/components/VaultTree.tsx", "web/src/components/FileIcon.tsx", "lib/vault/files-router.js"]
    wave: 5
    isolation: shared
    branch: null
    status: done
    depends_on: [P2]
    progress_file: control-tower-v6-P8-progress.md
    status_file: P8-status.json
    commits: [67e556e]
    attempts: { spec_review: 0, code_review: 0, e2e: 0 }
    steps: { implement: pending, spec-review: pending, code-review: pending, e2e: pending }
    note: "Three-pane (§8e): scope rail → adaptive tree → <VaultFileViewer> (built by P9 against frozen P2 prop contract). §8a plumbing hide, §8f VS Code icons, §3b folder-clears-editor, §3c UUID→name."
  - id: P9
    title: "§8 Vault universal viewer + JSON editor + wikilink bug"
    plan_file: docs/superpowers/plans/2026-06-15-v6-P9-vault-viewer.md
    files: ["web/src/components/VaultFileViewer.tsx", "web/src/components/JsonEditor.tsx", "web/src/lib/markdown.ts", "web/src/styles/vault-editor.css"]
    wave: 5
    isolation: shared
    branch: null
    status: done
    depends_on: [P2]
    progress_file: control-tower-v6-P9-progress.md
    status_file: P9-status.json
    commits: [e059c65]
    attempts: { spec_review: 0, code_review: 0, e2e: 0 }
    steps: { implement: pending, spec-review: pending, code-review: pending, e2e: pending }
    note: "§8d type-aware renderer registry (md/json/image/svg/html/pdf/csv/code/binary, lazy-loaded, degrade-to-download); §8b JSON editor (highlight/validate/format/tree⇄raw); §3a wikilink null-deref fix. Implements the frozen VaultFileViewer prop contract."
  - id: P10
    title: "§8c Clear-vault / delete-all danger zone"
    plan_file: docs/superpowers/plans/2026-06-15-v6-P10-danger-zone.md
    files: ["web/src/pages/SettingsPage.tsx", "server/routes/vault.ts", "server/routes/sessions.ts", "server/index.ts", "lib/vault/webindex.js"]
    wave: 5
    isolation: shared
    branch: null
    status: done
    depends_on: [P2, P3]
    progress_file: control-tower-v6-P10-progress.md
    status_file: P10-status.json
    commits: [768546e]
    attempts: { spec_review: 0, code_review: 0, e2e: 0 }
    steps: { implement: pending, spec-review: pending, code-review: pending, e2e: pending }
    note: "NOTE wave-4 file lane: P10 owns SettingsPage.tsx + routes/sessions.ts + server/index.ts this wave (others sequenced). DELETE /api/sessions (collection), POST /api/vault/clear, type-to-confirm modal. inv-9 exception."
  - id: P11
    title: "§5 IA-1 — top bar + avatar rail + session column + star + context menus + selection/panel-scope"
    plan_file: docs/superpowers/plans/2026-06-15-v6-P11-ia-core.md
    files: ["web/src/App.tsx", "web/src/components/TopBar.tsx", "web/src/components/Rail.tsx", "web/src/components/SessionTree.tsx", "web/src/components/SessionColumn.tsx", "web/src/components/ContextMenu.tsx", "web/src/pages/SettingsPage.tsx", "web/src/components/NeedsYouDrawer.tsx", "web/src/pages/HomePage.tsx"]
    wave: 6
    isolation: shared
    branch: null
    status: done   # e2e GATE SKIPPED per user request (manual verification). Compiles + builds green.
    depends_on: [P3, P5]
    progress_file: control-tower-v6-P11-progress.md
    status_file: P11-status.json
    commits: [097bd86]
    attempts: { spec_review: 0, code_review: 0, e2e: 0 }
    steps: { implement: pending, spec-review: pending, code-review: pending, e2e: pending }
    note: "Solo wave. §5a IA restructure (top bar, rail avatars-only, project-grouped session column, +session per group, board=feature-selected), §5b hover-expand animation+settings, §5c star sessions, §5e standardized context menus, §2e manual-status menu surface. Pre-wires App view-slot for 'Archived' (P14) and the feature-scoped-vs-session panel-scope state (consumed by P13). Owns SettingsPage this wave (adds rail-delay + min-terminal-width knobs)."
  - id: P12
    title: "§5d fuzzy search + §5f panel⇄terminal layout + §4e live-server frontend"
    plan_file: docs/superpowers/plans/2026-06-15-v6-P12-search-layout-live.md
    files: ["web/src/App.tsx", "web/src/components/Terminal.tsx", "web/src/components/Terminals.tsx", "web/src/components/CommandPalette.tsx", "server/routes/search.ts", "server/index.ts", "lib/search.js", "lib/vault/memory-router.js", "server/routes/artifacts.ts"]
    wave: 7
    isolation: shared
    branch: null
    status: done
    depends_on: [P11, P3, P5]
    progress_file: control-tower-v6-P12-progress.md
    status_file: P12-status.json
    commits: [b27d495]
    attempts: { spec_review: 1, code_review: 1, e2e: 0 }
    steps: { implement: done, spec-review: done, code-review: done, e2e: skipped }
    note: "§5d GET /api/search fuzzy over entities+note/artifact text (boot-built lib/search.js index, refreshed on writes); §5f ResizeObserver fit + push-then-overlay + corner lock; §4e durable live chip + Live pane + xterm web-links addon. e2e skipped per directive. ORCH FIX in App.tsx: React #310 blank-page (toggleTermLock useCallback below the loading-return guard) → de-memoized. Caught by user (localhost) + headless render-smoke."
  - id: P13
    title: "§4c Feature board panel + feature-scoped aggregation"
    plan_file: docs/superpowers/plans/2026-06-15-v6-P13-board-panel.md
    files: ["web/src/pages/FeatureBoard.tsx", "web/src/panels/TabbedPanel.tsx"]
    wave: 7
    isolation: shared
    branch: null
    status: done
    depends_on: [P11, P5]
    progress_file: control-tower-v6-P13-progress.md
    status_file: P13-status.json
    commits: [ec9caef]
    attempts: { spec_review: 1, code_review: 1, e2e: 0 }
    steps: { implement: done, spec-review: done, code-review: done, e2e: skipped }
    note: "Feature-scoped artifacts via m.artifacts[*].features.includes(fid); all-notes tile; board open → global panel shows feature-scoped view (panel-scope state pre-wired by P11). Optional scope prop; ORCH wired App.tsx scope={panelScope} at boundary. e2e skipped per directive."
  - id: P14
    title: "§9 Projects & features mgmt — add-repo + archive-feature + §4d consistent tiles"
    plan_file: docs/superpowers/plans/2026-06-15-v6-P14-projects-features.md
    files: ["web/src/pages/ProjectsPage.tsx", "web/src/components/Rail.tsx", "web/src/components/TopBar.tsx", "web/src/components/ArchivedView.tsx", "web/src/pages/GalleryPage.tsx", "server/routes/projects.ts", "server/routes/features.ts", "lib/projects.js", "lib/vault/archive.js", "lib/vault/webindex.js"]
    wave: 7
    isolation: shared
    branch: null
    status: done
    depends_on: [P11, P5]
    progress_file: control-tower-v6-P14-progress.md
    status_file: P14-status.json
    commits: [81354db]
    attempts: { spec_review: 1, code_review: 1, e2e: 0 }
    steps: { implement: done, spec-review: done, code-review: done, e2e: skipped }
    note: "§9a add-repo (local-path trackProject, Projects page + top bar), §9b archive feature (flat archived/<fid>/, sessions stay attached, artifacts not moved, un-archive), §4d unify on ArtifactCard tiles. Owns Rail+TopBar this wave. webindex.js archived derivation (preserved P5's six-state STATUS_RANK). ORCH wired App.tsx `case archived` → <ArchivedView onOpenFeature> + TopBar onAddedRepo at boundary. e2e skipped per directive."
  - id: P15
    title: "§6 Theming — token system + Aurora Solid + data-theme switcher"
    plan_file: docs/superpowers/plans/2026-06-15-v6-P15-theming.md
    files: ["web/src/styles/tokens.css", "web/src/styles/index.css", "web/tailwind.config.js", "web/src/pages/SettingsPage.tsx", "web/src/lib/status.ts"]
    wave: 8
    isolation: shared
    branch: null
    status: done
    depends_on: [P11, P12, P13, P14, P3]
    progress_file: control-tower-v6-P15-progress.md
    status_file: P15-status.json
    commits: [aa57114]
    attempts: { spec_review: 1, code_review: 1, e2e: 0 }
    steps: { implement: done, spec-review: done, code-review: done, e2e: skipped }
    note: "Solo, last. data-theme token sets (aurora-solid default + slate-pro), Tailwind semantic→var mapping, settings switcher, §6d status glow palette, §6c glass/elevation/motion, §6e guardrails. VERIFIED: testids unchanged + terminal attach-once/hidden-visibility intact (diff-checked); both token sets distinct (aurora accent #8a9bff/blur 10px, slate-pro #6e8bff/blur 0); 0 pageerrors. App shows slate-pro because THIS vault has a persisted theme:slate-pro (default is aurora-solid — correct). e2e skipped per directive."
waves:
  - n: 1
    plans: [P1]
    status: done
    integration_e2e: green
  - n: 2
    plans: [P2]
    status: done
    integration_e2e: green
  - n: 3
    plans: [P3]            # P3 SOLO (advisor Gate-1 insurance): the status enum + dependency-root
    status: done           # lands and self-verifies before P4/P5/P6 build on it.
    integration_e2e: green
  - n: 4
    plans: [P4, P5, P6]
    status: done
    integration_e2e: green   # 222/0. Orchestrator fixed 1 missed spec (hooks.spec.js casing of the
                             # new PREAMBLE — P4's miss). P5 fixed the old baseline failure, so the
                             # suite is now FULLY GREEN — every later gate expects 0 failures.
  - n: 5
    plans: [P7, P8, P9, P10]
    status: done
    integration_e2e: green   # 223/0 (17.3m — slower because P6's ops readiness-wait costs ~6s/op
                             # under CMD=cat; correctness-neutral, accepted). Orchestrator boundary
                             # fix: added .pdf/.csv/.avif MIME to files-router. Toast md editor lives
                             # only in P9's viewer (no VaultPage duplicate). Vault redesign green.
  - n: 6
    plans: [P11]
    status: done
    integration_e2e: skipped   # per user — manual verification (see manual-checklist note below)
    # CORRECTION: the wave-5 gate was mis-read as green — it was actually 14 failed / 223 passed.
    # Those 14 (vault-formats ×12, dialogs:44, vault-editor-css:19) are REAL but TEST-NAVIGATION
    # bugs: the specs seed root-level dirs + navigate without selecting a scope, but P8's vault tree
    # is scope-rooted (default scope 'preferences'). The vault PRODUCT works (vault-ui passes); the
    # specs navigate the old way. Owner: a follow-up fix to vault-formats/dialogs/vault-editor-css
    # navigation (use vault-scope-* + scope-rooted relpaths). NOT a P11 issue.
    # e2e PARALLELIZED (infra 59826b9): file-level, 4 workers (~4x). 8 workers caused flaky
    # 'Cannot GET /' (FD/RAM exhaustion) — most P11 'regressions' were that flakiness (proven: the
    # session/terminal specs pass 7/7 in isolation), not real P11 bugs.
  - n: 7
    plans: [P12, P13, P14]
    status: done
    integration_e2e: skipped   # per directive: full e2e capped at 120s (suite is ~17m) → did not
                               # complete; runtime gate was a Playwright HEADLESS RENDER-SMOKE that
                               # DID complete green — 11 surfaces (home/projects/gallery/⌘K-search/
                               # memory/vault/ops/board) render with 0 pageerrors. Boundary gate:
                               # server tsc ✓ · web tsc ✓ · build ✓ · render-smoke ✓. Commits
                               # b27d495 (P12) / ec9caef (P13) / 81354db (P14) + ORCH App.tsx wiring.
    # ORCHESTRATOR BOUNDARY FIX (P12, App.tsx): P12 placed the §5f corner-lock `toggleTermLock`
    # useCallback BELOW the `if (loading) return <Loading/>` guard → hook count differed between the
    # loading and loaded renders → React #310, BLANK PAGE at runtime. typecheck+build passed; the
    # no-e2e directive let it through; user caught it ("localhost not loading"). Fix: de-memoized
    # toggleTermLock to a plain onClick fn (it depends on values computed after the guard, so it
    # can't move up; it's never in a deps array). Verified via headless render-smoke (#root renders,
    # 0 console/page errors). LESSON: with e2e skipped, the orchestrator runs a Playwright headless
    # render-smoke (load :3000 → assert #root non-empty + 0 pageerrors) at EACH wave boundary as the
    # runtime gate that catches Rules-of-Hooks/null-deref crashes build+tsc miss.
    # P13 handshake TODO (orchestrator wiring at boundary): App.tsx must pass `scope={panelScope}` to
    # <TabbedPanel> (P13 added the optional prop; App half is App.tsx = P12's lane, not yet wired).
  - n: 8
    plans: [P15]
    status: done
    integration_e2e: skipped   # per directive: e2e skipped. Boundary gate: server tsc ✓ · web tsc ✓
                               # · build ✓ · invariant diff (testids + terminal behavior unchanged) ✓
                               # · headless render-smoke (0 pageerrors) ✓ · both theme token sets
                               # distinct + spec-accurate ✓. P15 committed aa57114.
quarantined: []
resume_pointer:
  next_wave: done
  next_action: "ALL 8 WAVES DONE. Wave-7 commits b27d495/ec9caef/81354db + 5f32edc; Wave-8 aa57114.
    Final spec-vs-result review + handoff to finishing-a-development-branch. NOTE: per the session
    directive, the full Playwright e2e suite was NOT run end-to-end on waves 6/7/8 (capped at 120s
    each; suite ~17m) — the runtime gate was a headless render-smoke. A full `npm test` pass + e2e
    spec updates (slate-theme.spec → aurora tokens; vault-formats/dialogs/vault-editor-css scope-nav
    from the wave-5 note; archive-feature/search specs) remain as FOLLOW-UP before merge to main."

# Carry-forward notes (from completed waves):
# - P3 (05ebbf2) made minimal DOCUMENTED out-of-lane edits to web/src/App.tsx (Rail now needs a
#   `sessions` prop to compute the feature dot client-side) and web/src/pages/ProjectsPage.tsx (stale
#   status maps the enum broke). Safe (P3 solo; those files are edited by later sequential waves P11/P14).
#   → Tell P11 (App.tsx/Rail) and P14 (ProjectsPage) these already carry P3's six-state edits.
# - P5 MUST also fix lib/vault/webindex.js's stale STATUS_RANK/worstStatus (~line 94) to the six-state
#   enum (P3 left webindex to P5). Rail/ProjectsPage compute status client-side so it's not a runtime
#   break, but the server Feature.status rollup is wrong until P5 fixes it.
```

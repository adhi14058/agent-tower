# Control Tower v5 — Wave Execution Manifest

Single source of truth for the wave-driven build of the v5 spec. Orchestrator-written.
Human-readable narrative companion: `docs/superpowers/plans/2026-06-13-control-tower-v5-fixes-and-extensions-PROGRESS.md`.
Rolled-up REVIEW-ME view: `control-tower-v5-progress.md` (this dir).

This run is a **resume**: the 13 plans were pre-written and sync-checked; Theme 1 (P1–P4) was
already implemented, reviewed, and green (187 passed / 1 known flake) before the skill was adopted.
Per-plan progress files live in this dir as `control-tower-v5-P<n>-progress.md`.

```yaml
feature: control-tower-v5
spec: docs/superpowers/specs/2026-06-13-control-tower-v5-fixes-and-extensions-design.md
created: 2026-06-14
status: done                      # all 7 waves green; 13/13 plans shipped (209 passed / 1 pre-existing flake)
review_pref: "no"                 # user: "go full autonomous"
git: true
baseline_commit: 9d218c4          # Theme 1 complete; gate green 187/1-known-flake
known_flake: "test/e2e/artifacts-ui.spec.js — auto-open badge CSS fade opacity stays 1 under headless; pre-existing, baseline-reproduced. 'N passed / 1 failed (this)' == GREEN."
advisor_gate:
  loops_used: 1
  outcome: passed                 # 1 major finding (lane sufficiency) fixed below; coverage/ordering/deps confirmed sound
plans:
  - id: P1
    title: "Artifacts v2 — identity (keystone)"
    plan_file: docs/superpowers/plans/2026-06-13-v5-artifacts-v2-identity.md
    files: [lib/artifacts/id.js, lib/artifacts/meta.js, lib/vault/layout.js, lib/artifacts/index.js, lib/artifacts/serve.js, lib/artifacts/thumbnail.js, lib/vault/webindex.js, server/routes/sessions.ts, server/routes/artifacts.ts, web/src/types.ts, web/src/components/ArtifactViewer.tsx, web/src/components/tabs/ArtifactsTab.tsx, web/src/pages/GalleryPage.tsx]
    wave: 1
    isolation: shared
    branch: null
    status: done
    depends_on: []
    commits: ["92c3300", "62b68a4"]
    attempts: { spec_review: 1, e2e: 1 }
  - id: P2
    title: "Artifacts v2 — preview-surfaces"
    plan_file: docs/superpowers/plans/2026-06-13-v5-artifacts-v2-preview-surfaces.md
    files: [web/src/lib/markdown.ts, web/src/lib/previewHome.ts, web/src/components/MainArtifactOverlay.tsx, web/src/components/ArtifactViewer.tsx, web/src/pages/VaultPage.tsx, web/src/App.tsx, web/src/components/ArtifactDrawer.tsx, web/src/components/tabs/ArtifactsTab.tsx]
    wave: 1
    isolation: shared
    status: done
    depends_on: [P1]
    commits: ["9659ef7", "a1d7012"]
    attempts: { spec_review: 1, e2e: 1 }
  - id: P3
    title: "Artifacts v2 — live-server"
    plan_file: docs/superpowers/plans/2026-06-13-v5-artifacts-v2-live-server.md
    files: [lib/artifacts/url.js, server/routes/live.ts, lib/artifacts/index.js, server/registry.ts, server/types.ts, server/index.ts, server/routes/artifacts.ts, web/src/types.ts, web/src/components/ArtifactViewer.tsx, web/src/components/Terminals.tsx, lib/vault/webindex.js]
    wave: 1
    isolation: shared
    status: done
    depends_on: [P1]
    commits: ["02c867e", "3e8bc5d"]
    attempts: { spec_review: 1, e2e: 1 }
  - id: P4
    title: "Artifacts v2 — sharing"
    plan_file: docs/superpowers/plans/2026-06-13-v5-artifacts-v2-sharing.md
    files: [lib/artifacts/meta.js, server/routes/artifacts.ts, lib/artifacts/serve.js, web/src/types.ts, web/src/components/ArtifactDrawer.tsx, web/src/App.tsx, web/src/components/tabs/ArtifactsTab.tsx, web/src/components/CommandPalette.tsx]
    wave: 1
    isolation: shared
    status: done
    depends_on: [P1]
    commits: ["9660b43", "9d218c4"]
    attempts: { spec_review: 1, e2e: 1 }
  - id: P5
    title: "Theme 2a — context-menu primitive"
    plan_file: docs/superpowers/plans/2026-06-13-v5-theme2a-context-menu.md
    files: [web/src/components/ContextMenu.tsx, web/src/main.tsx, web/src/components/SessionTree.tsx, web/src/components/DialogProvider.tsx, test/e2e/context-menu.spec.js]
    wave: 2
    isolation: worktree
    branch: null
    status: done
    branch: "worktree-agent-a2b68221acb5e0ff3 (merged)"
    depends_on: []
    progress_file: control-tower-v5-P5-progress.md
    commits: ["4603694", "c36a457"]
    attempts: { spec_review: 1, e2e: 1 }
  - id: P7
    title: "Theme 2c — command system"
    plan_file: docs/superpowers/plans/2026-06-13-v5-theme2c-command-system.md
    files: [server/config.ts, mcp/fleet-mcp.js, server/routes/ui.ts, server/index.ts, server/types.ts, web/src/types.ts, web/src/App.tsx, "skills/fleet-user/**", test/e2e/command-system.spec.js]
    wave: 2
    isolation: worktree
    branch: null
    status: done
    branch: "worktree-agent-ab2436dd8d3d76544 (merged)"
    depends_on: []
    progress_file: control-tower-v5-P7-progress.md
    commits: ["58aa00a", "3575482"]
    attempts: { spec_review: 1, e2e: 1 }
    note: "gate caught smart-quote corruption in fleet-mcp.js (orchestrator fix 3575482→repaired) + out-of-lane mcp-facade tool-list assertion updated"
  - id: P6
    title: "Theme 2b — vault three-pane"
    plan_file: docs/superpowers/plans/2026-06-13-v5-theme2b-vault-three-pane.md
    files: [lib/vault/files-router.js, web/src/pages/VaultPage.tsx, test/e2e/vault-mutations.spec.js, test/e2e/vault-ui.spec.js]
    wave: 3
    isolation: worktree
    branch: null
    status: done
    branch: "worktree-agent-a4c77f21dd0787319 (merged)"
    depends_on: [P5]
    progress_file: control-tower-v5-P6-progress.md
    commits: ["e2f1bac", "331bb5b", "c17ec51", "69c55f4"]
    attempts: { spec_review: 1, e2e: 1 }
    note: "digest.md unlocked from structural lock (preserves shipped pinned-digest memory feature; spec-reviewer confirmed correct reconciliation). Out-of-lane vault specs (vault-formats/dialogs/vault-editor-css) updated for three-pane nav in integration commit 06b03ad."
  - id: P8
    title: "Theme 3a — adddir propagation (+ feature menu Task 4)"
    plan_file: docs/superpowers/plans/2026-06-13-v5-theme3a-adddir-propagation.md
    files: [server/registry.ts, server/routes/features.ts, server/routes/sessions.ts, web/src/components/Rail.tsx, test/e2e/add-dir.spec.js, test/e2e/feature-menu.spec.js]
    wave: 3
    isolation: worktree
    branch: null
    status: done
    branch: "worktree-agent-aa106e39f15e770e7 (merged)"
    depends_on: [P5]
    progress_file: control-tower-v5-P8-progress.md
    commits: ["cedf426", "a6f8cd8", "9dbe990", "21d06ce"]
    attempts: { spec_review: 1, e2e: 1 }
    note: "clean (no out-of-lane needs); psegForPath imported from ../registry (it's there, not paths.js)"
  - id: P10
    title: "Theme 3c — projects page"
    plan_file: docs/superpowers/plans/2026-06-13-v5-theme3c-projects-page.md
    files: [web/src/pages/ProjectsPage.tsx, test/e2e/projects.spec.js]
    wave: 3
    isolation: worktree
    branch: null
    status: done
    branch: "worktree-agent-a6897c69106155385 (merged)"
    depends_on: [P5]
    progress_file: control-tower-v5-P10-progress.md
    commits: ["0115ed5", "c68e3d4"]
    attempts: { spec_review: 1, e2e: 1 }
    note: "reused existing onJumpSession prop (no App.tsx edit); out-of-lane projects-nav stale tests removed in 06b03ad"
  - id: P9
    title: "Theme 3b — AI rename MCP"
    plan_file: docs/superpowers/plans/2026-06-13-v5-theme3b-ai-rename.md
    files: [server/routes/sessions.ts, mcp/fleet-mcp.js, lib/vault/context.js, web/src/components/SessionTree.tsx, "skills/fleet-user/skills/fleet-rename/**", test/e2e/ai-rename.spec.js]
    wave: 4
    isolation: shared
    branch: null
    status: done
    branch: null
    depends_on: [P5, P7, P8]
    progress_file: control-tower-v5-P9-progress.md
    commits: ["8e97d51", "51904fa", "cb35f1f"]
    attempts: { spec_review: 1, e2e: 1 }
    note: "sequential (shared dir); used ASCII quotes in fleet-mcp.js (avoided the P7 smart-quote pitfall); orchestrator updated out-of-lane mcp-facade tool-list assertion (now 6 tools)"
  - id: P11
    title: "Theme 4a — settings page"
    plan_file: docs/superpowers/plans/2026-06-13-v5-theme4a-settings.md
    files: [lib/vault/settings.js, server/routes/settings.ts, server/index.ts, lib/vault/context.js, web/src/pages/SettingsPage.tsx, web/src/App.tsx, web/src/types.ts, web/src/components/Rail.tsx, test/e2e/settings.spec.js]
    wave: 5
    isolation: shared
    branch: null
    status: done
    branch: null
    depends_on: []
    progress_file: control-tower-v5-P11-progress.md
    commits: ["8f81713", "06e3ab1"]
    attempts: { spec_review: 1, e2e: 1 }
    note: "perTurnCapture live (gates preamble, ON-path unregressed); aiAutoRename interactive-but-inert (consumer out-of-lane); 16 knobs render 'soon' (honest deferral #13). Follow-on: wire soon knobs to consumers."
  - id: P12
    title: "Theme 4b — needs-you drawer"
    plan_file: docs/superpowers/plans/2026-06-13-v5-theme4b-needs-you-drawer.md
    files: [web/src/components/NeedsYouDrawer.tsx, web/src/pages/InboxPage.tsx, web/src/App.tsx, web/src/components/Rail.tsx, test/e2e/needs-you.spec.js]
    wave: 6
    isolation: shared
    branch: null
    status: done
    branch: null
    depends_on: [P11]
    progress_file: control-tower-v5-P12-progress.md
    commits: ["85fa0c5", "3aeb73e", "c3c336a"]
    attempts: { spec_review: 1, e2e: 2 }
    note: "drawer + auto-peek-on-Home. Integration fixes: auto-peek once-per-Home-visit (3aeb73e); close-drawer-on-navigation + Rail nav relative z-50 so the scrim never blocks other views/the rail (c3c336a, caught by ops-ui:121 at the gate). Out-of-lane home-inbox Test 1 updated for the auto-peek."
  - id: P13
    title: "Theme 5 — rail hover-expand (memory: no code)"
    plan_file: docs/superpowers/plans/2026-06-13-v5-theme5-rail-hover.md
    files: [web/src/components/Rail.tsx, web/src/App.tsx, test/e2e/rail-hover.spec.js]
    wave: 7
    isolation: shared
    branch: null
    status: done
    branch: null
    depends_on: [P11]
    progress_file: control-tower-v5-P13-progress.md
    commits: ["2511bc3", "1680260"]
    attempts: { spec_review: 1, e2e: 1 }
    note: "overlay positioned BESIDE the nav (left-[52px] z-[55], not over it) so nav clicks survive; no layout shift (main-area is a sibling). App reads railHoverExpand → orchestrator graduated that Settings knob to wired. Memory #7 = zero code (audited sound)."
waves:
  - n: 1
    purpose: "Theme 1 — Artifacts v2 (already shipped before skill adoption)"
    plans: [P1, P2, P3, P4]
    status: done
    integration_e2e: green
  - n: 2
    purpose: "Wave A — context-menu primitive + command system (disjoint, parallel)"
    plans: [P5, P7]
    status: done
    integration_e2e: green        # 191 passed / 1 known-flake
  - n: 3
    purpose: "Wave B — vault three-pane + projects page + adddir/feature-menu (disjoint, parallel)"
    plans: [P6, P10, P8]
    status: done
    integration_e2e: green        # 202 passed / 1 known-flake (out-of-lane vault/projects specs fixed in 06b03ad)
  - n: 4
    purpose: "Wave C — AI rename (needs sessions.ts after P8 + fleet-mcp/skills after P7)"
    plans: [P9]
    status: done
    integration_e2e: green        # 205 passed / 1 known-flake
  - n: 5
    purpose: "Wave D — settings page"
    plans: [P11]
    status: done
    integration_e2e: green        # 207 passed / 1 known-flake
  - n: 6
    purpose: "Wave E — needs-you drawer"
    plans: [P12]
    status: done
    integration_e2e: green        # 208 passed / 1 known-flake (after the close-on-nav + Rail z-50 fix)
  - n: 7
    purpose: "Wave F — rail hover-expand"
    plans: [P13]
    status: done
    integration_e2e: green        # 209 passed / 1 known-flake — FINAL
quarantined: []
resume_pointer:
  next_wave: null
  next_action: "COMPLETE — all 13 plans shipped + spec-reviewed; final gate 209 passed / 1 pre-existing flake. Remaining: whole-implementation spec-vs-result review + finishing-a-development-branch."
```

## Lane reconciliation (advisor Gate 1 — lane sufficiency, not just disjointness)

The advisor flagged that disjointness ≠ *sufficiency* (can each plan finish entirely within its
lane?). Two parallel plans would otherwise need out-of-lane `App.tsx` edits. Verified against the
real tree and resolved so the parallel waves stay disjoint:

- **P5 (context-menu):** `SessionTree` (App.tsx:419) does NOT receive `features` (the `features=`
  at App.tsx:436 is `SessionMenuBar`). P5's "Move to feature…" needs it. **Resolution:** P5 makes
  `SessionTree.features?` an **optional** prop (compiles unpassed; menu uses `features ?? []`) and
  does **NOT** edit App.tsx. The orchestrator adds `features={features}` to the App.tsx SessionTree
  render during the **Wave-2 merge** (App.tsx stays a P7-only edit in Wave 2). Logged here as the
  Wave-2 integration step.
- **P10 (projects-page):** the plan invented an `onActivateSession` prop, but ProjectsPage already
  receives **`onJumpSession={activate}`** (App.tsx:365/373). **Resolution:** P10 reuses the existing
  `onJumpSession` prop for activate-after-spawn — **no App.tsx edit**. Lane is sufficient as declared.

Coverage (§2–§5 + §3.1 feature-menu), cross-wave hot-file ordering, and dependency edges were all
confirmed sound by the advisor (incl. the deliberate choice that **P13 does NOT depend on P12** so a
P12 quarantine doesn't take down rail-hover).

## Notes (prose, outside the yaml)

- **Decomposition rationale:** parallel plans within each wave have **disjoint declared file sets**
  (verified). All cross-wave shared/hot files (`web/src/App.tsx`, `web/src/types.ts`,
  `server/index.ts`, `web/src/components/Rail.tsx`, `server/routes/sessions.ts`, `mcp/fleet-mcp.js`,
  `lib/vault/context.js`, `web/src/components/SessionTree.tsx`, `skills/fleet-user`) are touched in
  **different waves** (sequential) → no concurrent conflict. There is no separate final integration
  wave because the v5 plans self-contain their own wiring; sequential wave ordering serializes the
  hot-file edits instead.
- **Isolation:** parallel waves (2, 3) use **git worktree per plan** (separate index → safe
  concurrent commits) even though files are disjoint; the orchestrator merges branches sequentially
  (disjoint → clean) and runs the full green gate as the per-wave integration e2e. Single-plan waves
  (4–7) run in the shared dir.
- **Worker contract (worktree plans):** symlink deps
  (`ln -s /home/adhi/Projects/Personal/claude-over-web/node_modules node_modules`; web/ needs none),
  implement + commit on the worktree branch, verify with typecheck + non-browser targeted specs, do
  NOT run `npm run build`/browser specs (shared `.vite` contention) — the orchestrator runs the full
  gate post-merge. Stay strictly within the declared file set; flag BLOCKED if an out-of-lane file is
  needed.
- **Cadence:** implement (fresh agent) → separate spec-review → orchestrator merge + full green gate
  per wave. Retry cap 5 per loop; quarantine-and-continue on exhaustion; REVIEW-ME logged per plan.

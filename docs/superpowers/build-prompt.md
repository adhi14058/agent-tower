Autonomous build — Agent Control Tower flat-vault redesign. Run this end-to-end without
checking in with me.

READ FIRST (source of truth): CLAUDE.md, then the approved spec
docs/superpowers/specs/2026-06-12-flat-vault-multiproject-memory-gallery-design.md (Draft v4).
Implement that spec faithfully — no scope creep, no deviation. Work on the branch
feat/agent-control-tower (already checked out).

PHASE 0 — PLANS. Use the writing-plans skill to author all four plan files, one per the
spec's §19 build order, each with explicit "produced interfaces" + an "e2e test list":
  docs/superpowers/plans/2026-06-13-1-flat-vault-migrator-rehydration.md
  docs/superpowers/plans/2026-06-13-2-running-log-memory-injection.md
  docs/superpowers/plans/2026-06-13-3-feature-first-frontend-slate.md
  docs/superpowers/plans/2026-06-13-4-artifacts-gallery-thumbnails.md

REVIEW LOOP (mandatory — per plan AND per phase implementation): spawn a review subagent
that grades the artifact AGAINST THE SPEC (coverage, inter-plan interface consistency,
deviation/scope-creep, e2e completeness) and returns issues with severity. Revise →
re-review → loop until zero high/medium findings (converged = a round surfaces no new
substantive issue). Then call the advisor for a final cross-phase pass. If it oscillates
without converging, take the best decision, record why, and proceed.

Commit the 4 plans, then IMPLEMENT phases 1→4 in order. Per phase:
  1. Implement against its plan.
  2. Write e2e tests ONLY (Playwright, test/e2e/*.spec.js, existing harness:
     test/helpers/server.js + ws.js, hermetic temp vault, deterministic CMD like `cat`,
     recorded fixtures for ops/graphify/thumbnails). NO TDD, NO unit tests.
  3. Run `npm run build && npm test` — ALL GREEN is the gate; never advance with a red suite.
  4. Run the review loop on the diff vs the plan (until clean) + advisor.
  5. Commit the phase (update CLAUDE.md/README if architecture changed); use the repo's
     Co-Authored-By commit trailer.
  6. Next phase.

AUTONOMY: when in doubt, take the best decision from the spec's intent + existing code
patterns + decisions already recorded; write the decision down (in the plan + commit) and
keep going. Stop to ask me ONLY for (a) something destructive/irreversible, or (b) a genuine
spec contradiction you can't resolve.

DURABILITY (so a context compaction or a brand-new session never loses the thread): maintain
docs/superpowers/plans/PROGRESS.md, updated at every checkpoint — current phase, what's done,
what's next, key decisions + reasons, test status, last commit hash. Commit per phase.
Offload heavy reads/reviews/exploration to subagents so they return only conclusions. If you
are ever resumed, read PROGRESS.md + `git log` + the plan files and continue exactly where
you left off.

PRESERVE the core invariants (server-owned PTYs; atomic temp+rename structural writes;
derived/rebuildable web.json; 127.0.0.1-only, unauthenticated; no Anthropic API key, never
`claude -p`) per CLAUDE.md and the spec.

Start now with Phase 0.

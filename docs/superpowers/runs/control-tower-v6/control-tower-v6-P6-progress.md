# P6 — §7c/§7d Ops observability + reliable submit + view-only terminals — Progress

## Work log

### Task 1 — remove the dead `rehome-memory` op + skill (§7c)
`rehome-memory` was registered but **never enqueued** (verified — see REVIEW-ME). Removed across
all four touchpoints:
- `lib/ops/handlers/semantic.js` — dropped the `'rehome-memory': 'fleet-rehome-memory'` entry from
  `SLASH_COMMANDS` (only `consolidate`/`summarize`/`reconcile` remain).
- `server/ops/register.ts` — dropped `'rehome-memory'` from the semantic-op registration loop.
- `skills/tower-ops/skills/fleet-rehome-memory/` — `git rm -r` (the dir P1 deliberately left
  un-renamed for this plan).
- `skills/tower-ops/.claude-plugin/plugin.json` — removed `fleet-rehome-memory` from the plugin
  **description** (a stale manifest listing of a now-deleted skill; in-lane under `skills/`).

`grep -rn rehome-memory lib server skills` → the only residuals are two pure explanatory **comments**
in out-of-lane files (`lib/ops/handlers/move.js:5` correctly states the rehome follow-up "is gone";
`lib/ops/orchestrator.js:41` a generic multi-scope-lock example). Neither names a live code path;
left untouched (out of lane, accurate).

### Task 2 — per-op "fired because…" reason + manual/system legend (§7c)
**Key boundary finding (documented deviation — see REVIEW-ME):** P2 added `OpRecord.reason` to the
**types** (`web/src/types.ts:140`, `server/types.ts:56`) but **never wired the runtime** —
`lib/ops/orchestrator.js` `enqueue()` drops `reason` and `_public()` doesn't project it. The
orchestrator AND the enqueue sites that would set `reason` server-side (`lib/vault/memory-router.js`,
`server/routes/ops.ts`, `lib/ops/handlers/merge.js`) are **all out of P6's lane** in this parallel
wave. Spec §7c is explicitly a **Ops-page** concern ("Surface why an op fired **on the Ops page**";
the reason "renders" — a UI verb), so `reason` is **derived client-side** in `useOps.ts` — the single
point that normalizes both the initial `GET /api/ops` fetch and every live `{type:'op'}` frame, so
**every** OpRecord the UI consumes carries `.reason`. It honors a server-set `reason` first, so if a
boundary owner ever populates the wire field this fallback drops out cleanly.

- `web/src/pages/useOps.ts` — added `reasonFor(op)` + `enrich(op)` (applied at both ingestion
  points) and exported `triggerKind(triggeredBy) → 'manual' | 'system'`.
- `web/src/pages/OpsPage.tsx` — `TriggerLegend` (manual vs system, once at the top of the ops tree),
  a per-row `TriggerBadge`, and a "fired because" reason row in the op-info panel; phosphor
  discipline preserved (1px border, accent for manual / `--text-3` for system, no fill).

**Code-review must-fix applied:** the first cut keyed `reasonFor` off `op.name`, which mislabeled a
**merge-triggered** `summarize` (`triggeredBy:'system:merge'`) as "conflict resolved" (it's a merge,
not a conflict) and hardcoded `40` (wrong when `TOWER_CONSOLIDATE_N` is overridden). Refactored to
discriminate on **`op.triggeredBy`** — the field that actually encodes the WHY and the same field the
badge reads — so reason and badge can never contradict. Threshold isn't on the wire (only scope/key
are, in `args`), so consolidate now reads "scope `<key>` exceeded the **live-note threshold**"
(no stale number). Full mapping verified for every real trigger
(`system:retention`/`you:reconcile`/`system:resolve`/`system:merge`/`idle-defer`/default).

### Task 3 — decouple op command text from the submit keystroke (§7d)
The bug: writing `/<slash>\r` (and `prompt + '\r'`) in **one shot** immediately after spawning the
PTY fired the submit `\r` before Claude's TUI had painted its input prompt, so the `\r` was swallowed
and the command sat **unsubmitted** in the input box. Fix: a `submitWhenReady(session, line, …)`
helper that polls the session output **buffer** for readiness (non-empty = the TUI has painted
something), writes the **prompt text**, then sends a **bare `\r` as a separate, `submitDelayMs`-later
write** so it registers as a discrete submit.
- `lib/ops/handlers/semantic.js` — `submitWhenReady(session, \`/${slash}\`)`.
- `lib/rebuildGraph.js` — `submitWhenReady(session, prompt)` for `/graphify --update`.

**Readiness heuristic + chosen delay:** the plan's sanctioned `{ tries: 40, intervalMs: 150,
submitDelayMs: 250 }`. The buffer-non-empty + bounded-tries poll is a pragmatic stand-in for "input
prompt visible" — there is **no stable, reliable prompt-box marker** in the raw PTY byte stream
(Claude's TUI repaints with ANSI cursor moves, not a fixed sentinel), and grepping a brittle marker
would be flakier than the bounded poll, which **always terminates** (worst case `40×150ms = 6s`,
fire-and-forget — the op stays "running" and is settled by the completion bus regardless, so nothing
blocks on the timer). `submitDelayMs = 250ms` is the settle gap between the text landing and the
submit keystroke. The helper is **duplicated** in both files (plan-sanctioned: "shared or
duplicated"; a shared module would be a NEW out-of-lane file).

### Task 4 — view-only `<Terminal readOnly>` for ops watch (§7d)
- `web/src/components/Terminal.tsx` — added `readOnly?: boolean`. When set: `term.options.
  disableStdin = true` (kills xterm's own stdin path, incl. native Ctrl+V), and **all** input wiring
  is skipped — `onData→input`, Shift+Enter→input, Ctrl/Cmd+Shift+V paste→input, right-click
  contextmenu paste. **Output, `attach`, resize, and copy-selection are preserved** (copy sends no
  input frame). `readOnly` added to the mount-effect deps; safe — it's a static literal per call-site
  (`OpsWatchTerminals` hardcodes `readOnly`, `Terminals` omits it), never toggled on a mounted
  instance, so the attach-once/no-double-replay invariant holds.
- `web/src/pages/OpsWatchTerminals.tsx` — renders `<Terminal readOnly … />`.

### Narrow verification (per the parallel-wave mandate — no full suite, no commit)
- `node -e "require('./lib/ops/handlers/semantic.js'); require('./lib/rebuildGraph.js')"` → **ok**.
- `(cd web && npx tsc -p tsconfig.json --noEmit)` → **exit 0** (clean).
- `grep -rn rehome-memory lib server skills` → only the two out-of-lane comments noted above.
- `reasonFor`/`triggerKind` mapping simulated over all 9 real (name × trigger) cases → correct.
- `submitWhenReady` two-phase timing simulated in-process → text write synchronous (buffer ready),
  bare `\r` after 250ms; matches the updated `rebuild-graph-op.spec.js` assertions.

### e2e specs WRITTEN (not run — orchestrator runs the suite at the wave gate)
- `test/e2e/rebuild-graph-op.spec.js` — **updated** for the §7d two-phase write: the stub session now
  carries `buffer:'ready'` so readiness trips on the first tick (deterministic, no 6s wait); asserts
  `writes[0]` is the prompt and does **not** end with `\r`, then after `>submitDelayMs` a **second**
  write delivers the bare `\r`.
- `test/e2e/ops-ui.spec.js` — **added** two tests: (§7c) the trigger legend renders, a manual op
  (archive) shows a `manual` badge, and a system op (consolidate via the retention threshold) shows a
  `system` badge + the "exceeded the live-note threshold" reason; (§7d) typing + Shift+Enter + Enter
  into the selected **read-only** ops watch terminal produces **no new `input`** frame
  (`window.__towerSent` delta == 0).
- No spec referenced `rehome-memory` (`grep -rln rehome-memory test/` → none); nothing to remove.
- `consolidate.spec.js` is untouched and still drives a consolidate op to completion via the bus.

## REVIEW-ME

1. **`reason` is derived CLIENT-SIDE in `useOps.ts`, not set at enqueue / projected by the
   orchestrator** — because **P2 wired the `OpRecord.reason` type but not the runtime**
   (`lib/ops/orchestrator.js` `enqueue`/`_public` ignore it), and the orchestrator + every
   `reason`-setting enqueue site (`memory-router.js` consolidate, `ops.ts` reconcile/summarize,
   `merge.js` summarize) are **out of P6's lane** in this parallel wave. §7c is a Ops-page/"renders"
   concern, so deriving on the page is spec-faithful and keeps "every op carries a reason" true at the
   layer that's checked. **If a wire-level `reason` is ever required, the boundary owner populates
   `enqueue`/`_public` and the client fallback drops out automatically** (it honors a server-set
   `reason` first). Flagged so a server-side grep for `reason` population doesn't read as a defect.

2. **Readiness heuristic = buffer-non-empty + bounded tries** (`{40, 150ms, 250ms}`, the plan's
   sanctioned values). No stable TUI input-prompt marker exists in the raw byte stream, so a
   marker-match would be flakier than the bounded poll. Worst case ~6s, **fire-and-forget** — the op
   stays "running" and the completion bus settles it regardless, so the timer blocks nothing. Under
   the test `CMD=cat` (emits nothing until fed input) `ready()` only trips on the timeout, adding ~6s
   of background submit latency per spawned op in e2e — **harmless to correctness**, but relevant to
   the orchestrator running the full suite. `submitDelayMs=250ms` chosen as the text→submit settle
   gap.

3. **Confirmed nothing enqueued `rehome-memory` before deletion.** The only references were the
   `SLASH_COMMANDS` map entry, the `register.ts` registration-loop string, the `plugin.json`
   description, and the skill dir — all removed. No `enqueue({ name: 'rehome-memory' … })` exists
   anywhere in `lib`/`server`. The two surviving strings are out-of-lane explanatory comments.

4. **`submitWhenReady` is duplicated** in `semantic.js` and `rebuildGraph.js` (plan-sanctioned;
   a shared helper would be a new out-of-lane file). Timings are literals (not env-tunable) — the
   code reviewer noted `rebuildGraph.js` env-tunes its other delays; left as literals because the
   plan prescribed them and env knobs for a submit-timing detail would be YAGNI scope creep.

## Status
**DONE.** rehome-memory fully gone; per-op reason + manual/system legend (derived client-side,
consistent with the badge); both op handlers submit via the decoupled two-phase readiness-gated
write; ops watch terminals are strictly view-only. Narrow verify passed; e2e specs written (NOT run);
NOT committed — left in the working tree for the orchestrator's wave-boundary gate + commit.

# P3 — §2 Session lifecycle & status model (+§4e live-port backend) — Implementation Plan

> **For the plan-lead (wave-execution):** **NO TDD — implement → verify.** **Wave 3 is SOLO** (this is
> the status enum + dependency-root for nearly everything, so it lands and fully verifies before P4/P5/P6
> build on it). You MAY run the full green gate (`npm run typecheck && (cd web && npx tsc -p tsconfig.json
> --noEmit) && npm run build && npm test`) and you own the commit. Stay strictly in your lane.
> **All identifiers are post-P1: `TOWER_*` env, `withTowerConfig`.**

**Goal:** Replace the ad-hoc `working|active|idle|needs-you|exited|stopped` status with the spec's
six derived states (`error · inactive · new · working · needs-you · idle`), fix resume-flag parity,
add the state-gated manual override + star backend + feature add-dir propagation, move first-naming to
the first prompt, and make live-server port detection durable.

**Architecture:** Event-driven `setStatus` keyed off the existing hook seams (`/prompt`,`/status`),
plus `onExit` exit-code inspection for `error` vs `inactive`, plus the idle reaper for `working→idle`.
The new `SessionStatus` enum + a shared `web/src/lib/status.ts` (state → semantic token + label + rank)
are owned here; consumers (`Rail`/`SessionTree`/`HomePage`) re-bucket to it. P3 is the **sole** Wave-3
editor of `types.ts`/`registry.ts`/`Rail`/`SessionTree`/`HomePage` — no parallel collision.

**Tech Stack:** TS server (`tsx`, node-pty), React, bash hooks.

## The state model (spec §2a/§2e — implement exactly)
Resolution order per session: `error`/`inactive` (no live PTY) → else never-submitted → `new` → else
turn-in-flight → `working` → else awaiting-you → `needs-you` → else `idle`.

Transition map (auto = system event, man = manual): `inactive→new` open/reopen; `new→working` first
UserPromptSubmit; `working→needs-you` Stop/Notification; `needs-you→working` reply; `working→idle`
quiet>IDLE_MS; `idle→needs-you` late Stop/Notification; `idle→working` submit; `needs-you→idle` man
dismiss; `idle→needs-you` man flag; `new→idle` man "seen"; `new→needs-you` man flag;
`{new,needs-you,idle}→inactive` Close; `any live→error` crash (non-clean exit); `any live→inactive`
server restart; `error→new` Restart; `error→inactive` Dismiss. **`working` is never a manual target
and manual moves are rejected while `working`.**

## Files
- Modify: `server/types.ts` (SessionStatus enum), `web/src/types.ts` (SessionStatus enum)
- Create: `web/src/lib/status.ts`
- Modify: `server/registry.ts`, `server/config.ts`, `server/persisted.ts`,
  `server/routes/sessions.ts`, `server/routes/features.ts`, `server/routes/live.ts`,
  `hooks/stop.sh`, `hooks/notification.sh`,
  `web/src/components/Rail.tsx`, `web/src/components/SessionTree.tsx`, `web/src/pages/HomePage.tsx`

---

### Task 1: Change the `SessionStatus` enum (both type files, in lockstep)
- [ ] **Step 1:** In `server/types.ts:6` and `web/src/types.ts:6` set:
```ts
export type SessionStatus = 'error' | 'inactive' | 'new' | 'working' | 'needs-you' | 'idle';
```
- [ ] **Step 2:** Verify with `npm run typecheck` — it will now flag every stale literal
  (`'active'`/`'exited'`/`'stopped'`). That list IS your task checklist for Tasks 2–6. (Don't fix the
  web side yet; the web typecheck comes after Task 6.)

### Task 2: `web/src/lib/status.ts` — the single status presentation source
- [ ] **Step 1: Create it** (token names, NOT hex — P15 owns the palette values):
```ts
import type { SessionStatus } from '../types';
// Order = "worst first" for feature/group rollups (needs-you is most actionable).
export const STATUS_RANK: Record<SessionStatus, number> = {
  'needs-you': 5, working: 4, new: 3, error: 2, idle: 1, inactive: 0,
};
export const STATUS_LABEL: Record<SessionStatus, string> = {
  'needs-you': 'needs you', working: 'working', new: 'new', error: 'error',
  idle: 'idle', inactive: 'inactive',
};
// Map a state to a CSS custom-property name (defined per-theme by P15 §6d).
export const STATUS_VAR: Record<SessionStatus, string> = {
  'needs-you': 'var(--status-needs-you)', working: 'var(--status-working)',
  new: 'var(--status-new)', error: 'var(--status-error)',
  idle: 'var(--status-idle)', inactive: 'var(--status-inactive)',
};
// Dots that carry a glow (P15 §6d): needs-you/working/new/error. idle/inactive flat.
export const STATUS_GLOW: Record<SessionStatus, boolean> = {
  'needs-you': true, working: true, new: true, error: true, idle: false, inactive: false,
};
export function worstStatus(list: { status: SessionStatus }[]): SessionStatus {
  let best: SessionStatus = 'inactive';
  for (const s of list) if (STATUS_RANK[s.status] > STATUS_RANK[best]) best = s.status;
  return best;
}
```
- [ ] **Step 2:** Verify it typechecks: `(cd web && npx tsc -p web/src/lib/status.ts --noEmit 2>/dev/null || true)` (or rely on the web typecheck in Task 6).

### Task 3: registry.ts — spawn state, idle reaper, exit codes, summarize, durable ports
- [ ] **Step 1: Spawn enters `new`.** Replace the three `status: 'active'`/`session.status:'active'`
  occurrences (meta reuse ~L99, default meta ~L111, session object ~L158) with `'new'`. Set
  `meta.statusOverride = null` on spawn.
- [ ] **Step 2: Idle reaper** (~L47-55): only `working → idle`:
```ts
if (s.status === 'working' && s.lastActivity && now - s.lastActivity > IDLE_MS) setStatus(s, 'idle');
```
  (`new` and `needs-you` never time-decay.)
- [ ] **Step 3: Exit codes → error/inactive** (~L191). node-pty passes `{exitCode, signal}`:
```ts
term.onExit(({ exitCode, signal }) => {
  if (session._replaced) return;
  const naturalExit = sessions.get(id) === session;
  const clean = exitCode === 0 && !signal;
  if (naturalExit) {
    try { session.meta.status = clean ? 'inactive' : 'error';
          writeSessionMeta(id, session.meta); } catch { /* ignore */ }
  }
  broadcast(session, { type: 'exit', sessionId: id });
  // …existing delete/cleanup/reindex/tree-broadcast unchanged…
});
```
- [ ] **Step 4: Durable live-server ports** (replace the per-chunk scan ~L172-188). Scan an
  ANSI-stripped sliding tail of `session.buffer` (so a URL split across two reads is caught), add
  `0.0.0.0`, persist new ports to `meta.livePorts`, and still emit the live `port-detected` frame:
```ts
const LOCALHOST_RE = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0):(\d{2,5})/g;
// inside onData, after appending to buffer:
const tail = session.buffer.length > 4096 ? session.buffer.slice(-4096) : session.buffer;
const clean = tail.replace(ANSI_RE, '');
LOCALHOST_RE.lastIndex = 0; let m;
while ((m = LOCALHOST_RE.exec(clean)) !== null) {
  const port = Number(m[1]);
  if (port < 1 || port > 65535 || port === tower || session._seenPorts!.has(port)) continue;
  session._seenPorts!.add(port);
  session.meta.livePorts = [...new Set([...(session.meta.livePorts||[]), port])];
  try { writeSessionMeta(id, session.meta); } catch { /* ignore */ }
  broadcast(session, { type: 'port-detected', sessionId: id, port, url: `http://localhost:${port}` } as any);
}
```
  On spawn, seed `session._seenPorts = new Set(session.meta.livePorts || [])` so persisted ports
  aren't re-broadcast as new.
- [ ] **Step 5: summarize()** (~L246) — surface the new fields:
```ts
  statusOverride: s.meta?.statusOverride ?? null,
  starred: !!s.meta?.starred,
  livePorts: s.meta?.livePorts || [],
```
- [ ] **Step 6: Feature add-dir propagation on spawn (§2d).** In `spawnSession`, after `fid` is known,
  read the feature's repos and merge them into `added_dirs` (deduped, minus the cwd) BEFORE the
  `--add-dir` loop (~L122):
```ts
try {
  const { readFeatureMeta } = require('../lib/vault/meta');
  const feat = readFeatureMeta(fid);
  const repos = (feat && feat.pinnedProjects) || [];
  meta.added_dirs = [...new Set([...(meta.added_dirs||[]), ...repos])].filter((d) => d && d !== project.path);
} catch { /* feature may not exist yet */ }
```
  (Verify `pinnedProjects` are absolute paths; if they are psegs, resolve via `getWebIndex().projects[pseg].path`.)
- [ ] **Step 7:** Verify the server typecheck for registry: `npm run typecheck` (registry-related errors
  should clear; routes errors remain until Task 5).

### Task 4: config.ts — resume-flag parity (§2b)
- [ ] **Step 1:** Set the base default to inherit the spawn command:
```ts
const RESUME_BASE = process.env.TOWER_RESUME_CMD || `${DEFAULT_CMD} --resume`;
```
  (The per-session preference is applied in the resume route — Task 5.)

### Task 5: routes/sessions.ts — prompt/status derivation, first-name, manual override, star, resume base
- [ ] **Step 1: `/prompt` → working + clear override + first-name (§2c-a).** In the `/prompt` handler
  (~L307) set `working`, clear `statusOverride`, and (first prompt only) run the naming heuristic moved
  here from `/status`:
```ts
if (session) {
  if (!(session as any)._autoNamed && session.meta.name_source !== 'manual') {
    (session as any)._autoNamed = true;
    const label = nameFromTranscript(session.transcriptId);
    if (label) { session.meta.name = label; session.meta.name_source = 'auto'; session.label = label;
      deps.broadcast(session, { type: 'renamed', sessionId: session.id, name: label, name_source: 'auto' }); }
  }
  session.meta.statusOverride = null;
  try { deps.setStatus(session, 'working'); } catch { /* ignore */ }
}
```
- [ ] **Step 2: `/status` source mapping (§2a).** Remove the old auto-naming block (~L290-299) and map
  source → state; Stop/Notification → needs-you (clearing any override); session-start leaves `new`:
```ts
const { status, source } = (req.body || {}) as any;
const bySource: Record<string, SessionStatus|undefined> = { stop: 'needs-you', notification: 'needs-you', 'session-start': undefined };
const next = source in bySource ? bySource[source] : (status as SessionStatus | undefined);
if (next) { session.meta.statusOverride = null; deps.setStatus(session, next); }
```
- [ ] **Step 3: Manual override route (§2e) — new `POST /api/sessions/:id/status-override`:**
```ts
const SOFT_MOVES: Record<string, SessionStatus[]> = {
  new: ['idle', 'needs-you'], 'needs-you': ['idle'], idle: ['needs-you'],
};
r.post('/api/sessions/:id/status-override', (req, res) => {
  const session = deps.sessions.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'no such session' });
  if (session.status === 'working') return res.status(409).json({ error: 'locked while working' });
  const want = String((req.body||{}).status||'');
  const allowed = SOFT_MOVES[session.status] || [];
  if (!allowed.includes(want as SessionStatus)) return res.status(400).json({ error: `cannot move ${session.status} → ${want}` });
  session.meta.statusOverride = want;
  deps.setStatus(session, want as SessionStatus);
  res.json({ ok: true, status: want });
});
```
- [ ] **Step 4: Star backend (§5c) — new `POST /api/sessions/:id/star { value }`:** set
  `session.meta.starred = !!value` (or persisted meta for dormant via `readSessionMeta`),
  `writeSessionMeta`, `reindexSession`, broadcast `tree`. Return `{ ok, starred }`. (UI is P11.)
- [ ] **Step 5: Resume base prefers the session's own cmd (§2b).** At the resume spawn (~L255-257):
```ts
const baseResume = process.env.TOWER_RESUME_CMD ? RESUME_BASE
  : `${(persistedMeta && persistedMeta.cmd) || (base && base.cmd) || DEFAULT_CMD} --resume`;
if (resumeArg) spawnInput.cmd = `${baseResume} ${resumeArg}`;
```
  (`DEFAULT_CMD`, `base`/`persistedMeta` are in scope; import `DEFAULT_CMD` if not already.)
- [ ] **Step 6: Dismiss-crash → inactive.** Add the `error→inactive` "Dismiss" as a small route
  (`POST /api/sessions/:id/dismiss` → if dormant meta.status==='error', set 'inactive' + reindex +
  tree) OR reuse status-override semantics for dormant rows. (Reopen→new and Restart→new already exist
  via `/resume` and `/restart`, which now spawn `new`.)
- [ ] **Step 7:** Verify the full server typecheck: `npm run typecheck` → clean.

### Task 6: hooks + features propagation + frontend re-bucket
- [ ] **Step 1: hooks/stop.sh & notification.sh** — they already POST `/status` with a `source`; ensure
  `stop.sh` posts `{"source":"stop"}` and `notification.sh` posts `{"source":"notification"}` (the
  route now derives `needs-you`; the `status` value in the body is ignored for these sources). No new
  transport.
- [ ] **Step 2: routes/features.ts add-dir propagation (§2d).** Where a repo is attached/detached to a
  feature (the `add-project`/`remove-project` handlers), after updating `pinnedProjects`, propagate to
  every session of that feature: update each session's `meta.added_dirs` (add/remove the path, minus
  its cwd), `writeSessionMeta`; for **live** sessions not `working`, `session.pty.write('/add-dir <p>\r')`
  (add only); dormant pick it up on next open (Task 3 Step 6 re-seeds from the feature). Broadcast `tree`.
- [ ] **Step 3: persisted.ts rehydration (§2a).** Where dormant rows are built with `status:'stopped'`,
  instead read `meta.status`: keep `'error'`, otherwise normalize to `'inactive'`:
```ts
const st = meta.status === 'error' ? 'error' : 'inactive';
```
- [ ] **Step 4: Rail.tsx** — replace the old status→color map (~L27-30) with `STATUS_VAR`/`STATUS_GLOW`
  from `web/src/lib/status.ts`; compute the **feature avatar dot client-side** via
  `worstStatus(sessionsOfFeature)` (don't depend on the server `Feature.status` rank). Keep the
  working-dot pulse only for `working`.
- [ ] **Step 5: SessionTree.tsx** — replace its local `STATUS_RANK`/color map (~L13-35) with imports
  from `web/src/lib/status.ts`; map `isDormant` to `status==='inactive' || status==='error' || !running`;
  render the dormant label using `STATUS_LABEL`. (The full column restructure is P11 — here just keep
  it compiling + correct under the new enum.)
- [ ] **Step 6: HomePage.tsx** — re-bucket its status tiles/counts to the six states (the "your turn"
  count = `needs-you`); use `web/src/lib/status.ts`. Remove references to `active`/`exited`/`stopped`.
- [ ] **Step 7:** Verify the web typecheck: `(cd web && npx tsc -p tsconfig.json --noEmit)` → clean.

## Acceptance — SOLO wave: run the full gate yourself, then commit your lane files
After the tasks, run `npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build
&& npm test` → green (the artifacts baseline failure is P5's, Wave 4 — it may still show until then;
everything else must pass). Then `git add` your lane files (not `-A`) and
`git commit -m "feat(v6): §2 lifecycle & status model (+§4e live-port backend)"`. Tests to satisfy:
- **Resume parity (§2b):** an e2e that sets a deterministic `CMD` (and does NOT set `TOWER_RESUME_CMD`),
  spawns a session, reopens it dormant, and asserts the resume argv equals the fresh-spawn argv plus
  `--resume <tid>` (+ the same `withTowerConfig`/`--add-dir`).
- **Status model:** spawn→`new`; submit→`working`; stop→`needs-you`; manual override rejects while
  `working` (409) and allows `needs-you↔idle` / `new→{idle,needs-you}`; non-clean exit → dormant
  `error`, clean → dormant `inactive`.
- **Live ports:** a URL printed across two writes is detected once; `livePorts` appears in `summarize`.
- Existing specs touching status (`status-working`, `needs-you`, `idle-sweep`, `rehydration`,
  `persisted-sessions-ui`, `add-dir`, `ai-rename`, `live-server`) must be updated to the new enum/flow.

## REVIEW-ME guidance
- Non-Claude CLIs (no UserPromptSubmit hook) stay `new` until exit — accepted simplification (default
  CMD is `claude`). Document it.
- §2c "refined rename after ~3 turns" is implemented as a **standing SessionStart instruction owned by
  P4** (it edits `context.js`); P3 only does the immediate first-name. The `_renameTurns` server
  counter from the spec is dropped in favor of the agent-driven instruction (mirrors `remember`).
- `starred`/`statusOverride` on **dormant** rows require `web.json` passthrough — requested from **P5**
  (the Wave-3 owner of `webindex.js`); confirm P5 added it, else note the gap.

## Self-review
- Six states implemented with the exact transition map; `working` never manual; manual lock enforced
  server-side; resume parity derives (no hardcoded flag list); ports durable; first-name on first prompt.

# P8 — Theme 3a add-dir propagation + feature context menu (Task 4) — PROGRESS

Plan: `docs/superpowers/plans/2026-06-13-v5-theme3a-adddir-propagation.md`
Worktree branch: `worktree-agent-aa106e39f15e770e7`

## Status: DONE (in-lane). Both typechecks green; non-browser specs green.

## Tasks
- [x] Task 1 — `spawnSession` appends `--add-dir <dir>` for each `meta.added_dirs` (minus cwd), gated on `path.basename(file) === 'claude'`. Added additively after `writeSessionMeta(id, meta)`, before `pty.spawn`, leaving the live-server localhost sniffer untouched.
- [x] Task 2 — `POST /api/features/:fid/repos` (pin `pinnedProjects` + propagate `added_dirs` + live `/add-dir`), `DELETE /api/features/:fid/repos/:pseg` (un-pin only).
- [x] Task 3 — per-session `POST /api/sessions/:id/add-dir` now live-injects `/add-dir <dir>\r` into the running PTY (guarded `status !== 'working'`).
- [x] Task 4 — `POST /api/features/:fid/rename` (rename name, slug untouched) + `Rail.tsx` feature-avatar context menu (Rename feature + Add repo…).

## Verification
- `npm run typecheck` — PASS (server tsc).
- `(cd web && npx tsc -p tsconfig.json --noEmit)` — PASS (web tsc).
- `npx playwright test test/e2e/add-dir.spec.js` — 3 passed (spawn argv, feature-repos propagation, per-session live inject).
- `npx playwright test test/e2e/feature-menu.spec.js -g "rename route"` — 1 passed.
- NOT run locally (per cadence — orchestrator runs at wave gate): `npm run build`, the browser right-click test in feature-menu.spec.js.

## REVIEW-ME

### Exact meta module exports (verified by reading `lib/vault/meta.js`)
`module.exports` includes **all four** used: `readSessionMeta, writeSessionMeta, readFeatureMeta, writeFeatureMeta` (plus `defaultSessionMeta, defaultFeatureMeta, allocateFid, bumpNextIndex, ensureFeature`). Session + feature meta live in the SAME module (`lib/vault/meta.js`), not `notes.js` — the plan's open question is resolved: meta.js.

### psegForPath import source (DIVERGENCE from the plan's literal code — confirmed correct by advisor)
The plan's Task-2 snippet did `require('../../lib/vault/paths')` for `psegForPath`, but **`lib/vault/paths.js` does NOT export `psegForPath`** — it exports `psegFor(absPath, taken)`. The web-index-aware wrapper `psegForPath(absPath)` is defined and **exported by `server/registry.ts`** (in my lane). So `features.ts` does `import { psegForPath } from '../registry'`. No import cycle (registry imports neither routes nor index; verified). This avoids re-deriving the taken-map.

### The live-inject guard
Both injection sites use the identical guard `status !== 'working'` (never inject mid-turn):
- `features.ts` `/repos`: `if (live && live.status !== 'working') { try { live.pty.write(`/add-dir ${abs}\r`); } catch {} }`
- `sessions.ts` `/add-dir`: `if (session.status !== 'working') { try { session.pty.write(`/add-dir ${dir}\r`); } catch {} }`
A freshly spawned `cat`/`claude` session is `'active'`, so the inject fires — that is what makes the echo assertions in the specs pass.

### Feature field names (verified against `web/src/types.ts`)
`interface Feature { id, name, slug, projects, pinnedProjects, nextIndex, created, sessionIds, status }`. The menu uses `f.id` and `f.name` (and the existing avatar uses `f.slug`/`f.id`). Matches.

### add-dir argv detail
`spawnSession` pushes two separate argv entries (`args.push('--add-dir', d)`), deduped via `new Set(meta.added_dirs)`, excluding `project.path` (the spawn cwd). The fake-`claude` shim echoes `ARGV:$@`, so the spec asserts the buffer contains `--add-dir` and `/tmp/repoX` but NOT `--add-dir <cwd>`.

### Test-helper API correction (in-lane fix to the plan's test snippets)
The plan's `add-dir.spec.js` snippet used raw `ws.send(JSON.stringify(...))` + `ws.on('message', ...)`, but `test/helpers/ws.js#connect()` returns a WRAPPER: `await api.open()` first, then `api.send(obj)` (object, not string), `api.waitForOutput(sessionId, substr)`, `api.outputText`, `api.close()`. Without `await open()` the raw send throws `WebSocket is not open: readyState 0 (CONNECTING)`. Rewrote the three add-dir specs to the real helper API; assertions are unchanged in intent. The `feature-menu.spec.js` rename-route test uses only `fetch`, so it needed no change.

### trackProject wrapped (advisor catch)
The plan's `/repos` snippet called `trackProject(abs)` unwrapped; the propagation test passes a nonexistent `/tmp/billing-shared`. Mirrored the per-session route's `try { trackProject(abs); } catch {}` so a non-existent path can't 500 the endpoint.

### DialogProvider / ContextMenuProvider (out-of-lane verification only — no edit needed)
`web/src/main.tsx:12` already wraps `<App/>` in `<DialogProvider><ContextMenuProvider>…`, so `useDialog()` (which THROWS without a provider) is safe in `Rail` (a descendant). Confirmed by grep; no out-of-lane change required.

### Browser-test page-load de-risk (the one piece authored but not locally run)
The browser right-click test does `goto(?session=ID)` then clicks `rail-feature-<fid>`. Confirmed this renders by precedent: `move-session.spec.js` (in the 183-green suite) does `goto(srv.baseURL)` (bare, not even `?session=`), creates a session in a feature, then directly `.click()` `rail-feature-${fid}` — proving the rail lists EVERY feature avatar unconditionally (NOT project-gated). My `?session=ID` URL is a superset (also used by `artifacts-ui.spec.js`). So the avatar renders and the right-click target exists. (Orchestrator runs this test at the wave gate.)

### Ellipsis byte-check
`Add repo…` uses U+2026 (bytes `e2 80 a6`) byte-identically in both `Rail.tsx` and the `ctx-item-Add repo…` testid in `feature-menu.spec.js`, so the (orchestrator-run) browser test will match.

## Out-of-lane needs: NONE.

# P12 — fuzzy search · panel⇄terminal layout · live-server frontend

Spec: `docs/superpowers/specs/2026-06-14-control-tower-v6-overhaul-design.md` §5d, §5f, §4e.

**Goal:** boot-built fuzzy search across everything (`lib/search.js` + `GET /api/search`),
the push-then-overlay terminal⇄panel layout (ResizeObserver fit + corner lock), and the
durable live-server chip / Live pane / clickable terminal URLs.

## Lane (create/modify ONLY)
- Modify: `web/src/App.tsx`, `web/src/components/Terminal.tsx`, `web/src/components/Terminals.tsx`,
  `web/src/components/CommandPalette.tsx`, `lib/vault/memory-router.js`,
  `server/routes/artifacts.ts`, `server/index.ts`
- Create: `server/routes/search.ts`, `lib/search.js`

## Work log
- Read spec §5d/§5f/§4e + the full current state of every lane file and the read-only
  context it touches (types.ts livePorts, webindex.js shapes, settings knobs, live route,
  registry port sniffer, TabbedPanel + ArtifactsTab, notes/layout helpers).
- Confirmed P3 already made `livePorts` durable: `summarize()` returns `meta.livePorts`
  (registry.ts:315), `sessionSlice` normalizes it in web.json, persisted.ts rehydrates it.
  So Task 4's backend is done; my job is the *frontend surfacing*.
- Confirmed `@xterm/addon-web-links@0.12.0` installed at repo root (orchestrator).
- Confirmed Settings already has `minTerminalCols`, `panelOverlayPastMin`, `liveServer`
  knobs wired by P11 (SettingsPage.tsx) — I consume them, never edit SettingsPage.

### Task 1 — `lib/search.js` + `GET /api/search` (§5d backend)
- `lib/search.js`: boot-built in-memory index over web.json entities (features/sessions/
  projects/artifacts) + note BODIES (read per file via `readNote` for the files listed in
  `web.json.notes`). Entries `{type,id,title,snippet,route}`; ranked with the SAME
  `fuzzyScore` subsequence ranker the ⌘K palette uses, matching title AND a hidden `body`
  haystack. `buildIndex()`, `refresh(kind)` (note|artifact|entity|all), `search(q,{limit})`.
- `server/routes/search.ts`: `GET /api/search?q=&limit=` → `{ q, results }`. Registered in
  `server/index.ts` after settings; `buildIndex()` called on boot right after
  `rebuildWebIndex()` (so it reads a fresh web.json), wrapped best-effort.
- Incremental refresh wired one-line, best-effort: `refresh('note')` in
  `lib/vault/memory-router.js` after the note write+reindex; `refresh('artifact')` in
  `server/routes/artifacts.ts` after each registration (`POST /api/artifacts`,
  `/api/artifacts/url`, `/:id/ref`).
- Verified: `node -e require buildIndex` → ok; functional smoke against a synthetic vault
  ranks features/sessions/projects/artifacts/note-bodies with correct routes (token/refresh
  hit the note body; mockup hits the artifact).

### Task 2 — search pill + ⌘K wired to the endpoint (§5d frontend)
- `CommandPalette.tsx` rewritten to query `GET /api/search` (debounced 140ms, in-flight
  cancellation). Empty query → a LOCAL entity default (features+sessions+projects) for an
  instant "jump to" with no round-trip; typed query → the server index. Routes on select via
  the result's `route`: feature→`onOpenFeature`, session→`onActivateSession`,
  project→`onOpenProjectPseg`, artifact→`onOpenArtifact` (opens the shared artifact drawer),
  note→`onOpenNote` (opens it in the Vault).
- `App.tsx` call-site updated to the new prop contract; removed the now-dead
  `openProjectDetail` + the old `onLinkArtifact` affordance (moved to the drawer). The top-bar
  search pill already calls `onOpenPalette` (TopBar, P11) so pill + ⌘K share this one palette.

### Task 3 — ResizeObserver fit + push-then-overlay + corner lock (§5f)
- `Terminal.tsx`: a `ResizeObserver` on the host (rAF-debounced, gated on `active`) runs
  `fit()`+resize-nudge on ANY host width change — so collapsing the panel / pinning the lock
  reflows the terminal without a window resize. Window+activation nudges kept as
  belt-and-suspenders. Observer disconnected + rAF cancelled on unmount.
- `App.tsx`: measured `mainW` via a ResizeObserver on `main-area`. Derived push-then-overlay:
  the panel is a flex sibling until widening it would shrink the terminal below the floor
  (`minTerminalCols` setting, default 60), then it becomes a right-anchored `absolute` overlay
  (mild-glass `bg-bg-1/90` + `backdrop-blur-md` + drop shadow at the seam) over the live
  terminal (no scrim); the seam splitter is removed in overlay mode. `panelOverlayPastMin`
  setting opts out (panel clamps at the floor as a sibling instead).
- Corner lock (placement C) at the terminal's top-right: live `{cols}c 🔓/🔒` readout, subtle
  at rest (opacity-40), brightens on hover. Locking pins the terminal at its current live width
  and overlays immediately; unlocking returns to push-then-min. Persisted to
  `tower.layout.termLocked` / `tower.layout.termPinnedPx`.

### Task 4 — durable live chip + Live pane + clickable URLs (§4e frontend)
- `Terminals.tsx`: reads `livePorts` from the ACTIVE session summary (durable, P3) → the chip
  re-appears on reload/attach for any session; unions live `port-detected` frames. When the
  `liveServer` setting is ON, a detected port auto-registers a url artifact
  (`POST /api/artifacts/url`, idempotent per session+port) — surfaced in the Artifacts panel by
  the existing `artifact` WS frame (ArtifactsTab auto-opens it) — AND opens a dedicated "Live
  server :PORT" pane (a proxied `<iframe src="/api/live/<port>/">` overlay over the live
  terminal). When OFF, the durable chip is the affordance.
- `Terminal.tsx`: loads `@xterm/addon-web-links`; a localhost/127.0.0.1/0.0.0.0 link opens the
  Live pane via `onLocalLink(port)` (output-only, fine under readOnly); external URLs
  `window.open`. `onLocalLink` kept in a ref so the handler stays current without re-mounting
  (which would re-attach).
- `App.tsx` passes `liveServer={railSettings.liveServer}` to `<Terminals>`.

### Verify (own lane)
- `npm run typecheck` (server) → exit 0. `cd web && npx tsc -p tsconfig.json --noEmit` → clean
  (no errors in any lane file; no sibling errors present at this point). `lib/search.js` smoke
  + synthetic-vault functional smoke → pass. e2e SKIPPED per directive.

### Spec review (fresh agent) — SPEC_OK
- Verdict: `SPEC_OK` — every §5d/§5f/§4e requirement delivered, nothing extra, nothing out of
  lane. Reviewer confirmed the in-terminal Live pane is the sanctioned in-lane realization
  (TabbedPanel is P13's) and both surfaces (Artifacts panel + Live pane) are present.
- One benign edge flagged (not a deviation): clicking a brand-new, never-registered port could
  open the iframe before the `/api/artifacts/url` POST resolves → the proxy 403s for a tick.
  FIXED: `autoOpenPort` now opens the pane only AFTER the POST resolves (instant for already-
  registered/durable ports), guarded by an `activeIdRef` so a post-resolve open never pops a
  pane for a session you've switched away from. Re-typechecked green (web + server).

### Code-quality review (fresh agent) — no blockers
- Verdict: ship-able, no BLOCKERs, attach-once + visibility invariants preserved, all
  observers/timers/rAF cleaned up, refresh hooks correctly best-effort, fresh-vault boot safe.
- SHOULD-FIX applied:
  1. CommandPalette debounce re-fired on every WS status frame (because `localDefault` —
     recreated on each frame — was in the fetch effect's deps). FIXED: split into two effects —
     one for the empty-query local default (`[query, open, localDefault]`), one for the server
     fetch keyed ONLY on `[query, open]`. No more per-frame refetch.
  2. `onOpenArtifact` had no in-flight guard on the uncached-artifact full-feed fetch. FIXED:
     lifted to a memoized `openArtifactById` with an `artifactFetchInFlight` ref guard.
- NICE-TO-HAVE applied: removed the now-dead `artifacts` prop from CommandPalette (+ the App
  call-site arg + the `Artifact` import + the `void` silencer) — cleaner than the guard.
- NICE-TO-HAVE declined (informational, not worth churn): the `CHAR_PX` font-width constant is
  documented in-code as an approximation; the corrupted-localStorage lock edge falls back to
  the min floor benignly; the one-frame pre-measure column readout is cosmetic.
- Re-verified after fixes: web tsc clean, server tsc clean, `npm run build` succeeds (the
  `@xterm/addon-web-links` import resolves + bundles).

## REVIEW-ME
- **Boot index vs query-time scan (§5d cost):** chose the EAGER boot index. Cost is one
  `readNote` per live note file at boot + incremental `refresh` on writes; the entity half is
  free (web.json already in memory). The vault is small and notes are short, so this is cheap
  and gives instant queries. The plan's lighter fallback (query-time scan of web.json + note
  files) is acceptable if a vault ever grew huge; documented here, not taken today.
- **Where `refresh` is hooked:** `refresh('note')` in `memory-router.js` AFTER `reindexScope`
  (so `web.json.notes` is current before the index reads it); `refresh('artifact')` in
  `routes/artifacts.ts` after all three registration paths (register / url / ref) since
  `registerArtifact`/`registerUrlArtifact`/`addRef` each call `reindexArtifact` before
  returning. All best-effort one-liners — a refresh failure never affects the write. Did NOT
  edit `webindex.js` (P14's lane this wave).
- **Fuzzy ranker:** reused the existing `fuzzyScore` subsequence ranker (ported verbatim from
  CommandPalette into `lib/search.js`) so server search and the palette rank identically. It
  is permissive (subsequence) so it over-matches on long bodies — intentional, consistent with
  the existing ⌘K behavior. Type weights break score ties so an exact entity beats a body hit.
- **Overlay/lock thresholds (§5f):** `minTerminalCols` default 60 (from the P11 setting,
  clamped ≥20). Char width estimated at `CHAR_PX=8.13` (JetBrains Mono @13.5px) + 12px host
  padding → `minTerminalPx`. Decision uses the MEASURED main-area width (resolution-independent)
  minus tree + splitters + panel. `panelOverlayPastMin` (P11 setting) opts out of the overlay.
  Pinned width persists to `tower.layout.*` (clean-break v6 keys).
- **"Live pane" placement (§4e) — boundary call:** the spec says surface the live url in the
  Artifacts panel AND a dedicated "Live" pane/tab. `TabbedPanel.tsx` + `tabs/*` are SIBLING-
  owned (P13's panel-content lane / the PanelScope contract) and NOT in my file set, so I did
  NOT add a panel tab. Instead: (a) the Artifacts-panel half is satisfied by registering the
  url artifact — `ArtifactsTab` already auto-fetches + auto-opens it via the `artifact` WS
  frame, and `ArtifactViewer` already renders the live iframe; (b) the dedicated "Live pane" is
  rendered IN-LANE as an overlay over the always-mounted terminals (same pattern as
  MainArtifactOverlay/FeatureBoard), preserving attach-once. This keeps every edit inside my
  declared lane while delivering both surfaces the spec asks for.
- **Chip is now multi-port + durable:** the original chip handled a single transient port for
  the active session only. It now lists every durable `livePorts` entry as a clickable pill and
  re-appears on reload. Closing the Live pane returns to the chip (re-openable).

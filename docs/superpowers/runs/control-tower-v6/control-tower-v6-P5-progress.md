# P5 — §4a/§4b Artifacts rehydration + HTML preview + shared ArtifactCard — Progress

## Work log

### Repro-first audit (systematic-debugging) — confirmed root causes

**§4a (rehydration after restart) — NOT a backend bug; the on-disk round-trip is durable.**
Reproduced at the HTTP layer: create session → seed staging bundle → `POST /api/artifacts`
(promote) → restart server against the SAME vault → re-fetch `GET /api/artifacts?session=<id>`.
**The artifact reappears deterministically.** Mechanism verified:
- `promoteBundle` `renameSync`s the WHOLE staging dir into `vault/artifacts/<id>/` (entry +
  every co-located asset).
- The artifact's `meta.json` carries `refs:[session]`, `createdBy`, `features`.
- Boot's `rebuildWebIndex()` → `indexArtifactStore` rescans `vault/artifacts/*/meta.json` and
  re-derives the web.json slice (refs included).
- The dormant session keeps its **stable id** (rehydrated from web.json, shows `inactive`), so
  `refs.includes(session)` still matches → the right panel feed returns it.

Of the spec's three §4a candidates: **#1 staging-not-promoted is the only real loss path, but it
is NOT §4a's symptom.** An artifact that is *staged but never registered* (POST + the PostToolUse
hook both failed) was **never in web.json even pre-restart** — so it can't be "linked before, gone
after." It's a *delivery gap* (the notify never fired in production), not a restart-linkage break.
#2 (id instability) is disproved — the dormant id is stable. #3 (client fetch) keys on `sessionId`
and re-fetches correctly.

→ **Deliverable:** a round-trip rehydration e2e as a **regression guard**
(`test/e2e/artifacts-rehydration.spec.js`). No backend "fix" was manufactured for a path that
already works. **RECOMMENDATION (flagged, not built — out of §4a scope + a boot-semantics change
mid parallel wave):** if the never-registered-staging gap is worth closing, add a boot-time
reconciler that promotes orphaned `sessions/<id>/artifacts/<slug>/` bundles into the store. Left
for a follow-up plan; building it here would (a) solve a non-§4a problem, (b) risk promoting
half-written/non-artifact scratch dirs, (c) change boot semantics during Wave 4.

**§4b (HTML preview assets) — case (b) root-relative refs dominates.**
Reproduced with a multi-file bundle (`index.html` referencing a relative `style.css`, a
root-relative `/root.css`, and a nested `assets/x.svg`):
- `promoteBundle` **already moves the whole dir** → `assets/`, `style.css`, `root.css` are all
  co-located in the store. So **case (a) "assets not co-located" does not occur** when promotion
  runs.
- **Relative refs (`style.css`, `assets/x.svg`) already resolve (200)** against the iframe
  document URL.
- **Root-relative `/root.css` resolved to the SERVER root and 404'd** — the dominant bug, **case
  (b)**: the served HTML had no `<base>` and was not rewritten.

→ **Fix (server-side, in-lane):** in the `serve.js` file route, for a **TOP-LEVEL** `*.html`/`*.htm`
entry (`!entry.includes('/')`), inject `<base href="/api/artifacts/file/<id>/">` (id-keyed, matching
the flat `:id/*` route — NOT slug-keyed) right after `<head>`, and rewrite leading-slash local
`href`/`src` refs (`/x` → `x`, skipping `//host`, `http(s)://`, `/api/...`, and `data-*` via a
`(?<![\w-])` boundary). The leading-slash rewrite is the load-bearing fix (`<base>` alone does not
fix a root-absolute ref); the base href is the safety net + the anchor the rewrite resolves against.

**Code-review follow-up (gate, in `serve.js`):** the transform is **gated on a top-level entry**.
For `index.html` the injected base equals the document dir (a no-op for relative refs, while the
rewrite anchors `/x` to the artifact root). A SUB-DIR entry (`pages/x.html`) is streamed UNCHANGED:
an artifact-root `<base>` would wrongly re-root that page's co-located relative refs — so we skip it
and let the document URL resolve them (a nested entry's root-relative ref keeps its pre-§4b
behavior; rare, out of scope). The regex `(?<![\w-])` boundary also avoids rewriting a custom
`data-href`/`data-src`. Co-location authoring guidance added to the in-lane `tower-artifact/SKILL.md`
(the HTML-authoring html-over-md skill is out of lane).

**Task 5 (artifacts-ui.spec.js:99 fade) — narrow fade window vs. `expect.poll` backoff.**
Reproduced: opacity stays pinned at **1** for the full 6s poll window (flaky — sometimes passes).
Disproved the plan's re-broadcast hypothesis from primary source: `thumbnail.js` does **not**
broadcast a second `artifact` frame, and the e2e sets `TOWER_DISABLE_THUMBNAILS=1` → exactly ONE
frame arrives. Real cause: the old keyframe held opacity 1 until 70% of a 3s animation, so opacity
< 0.2 only in a ~0.3s window (≈2.7–3.0s), and the node unmounted at exactly 3.0s. `expect.poll`'s
exponential backoff (≈100→250→500→1000→2000ms) frequently brackets that narrow window so no sample
lands inside it before the 6s timeout → it reports the last-seen value `1`.

→ **Fix (robust, deterministic):**
- Keyframe now reaches opacity 0 by **50%** of the duration and **HOLDS** at 0 (`0%:1, 25%:1,
  50%:0, 100%:0`) → a wide low-opacity window any sample in the back half observes.
- Unmount is driven off **`onAnimationEnd`** (the fade and the unmount are the same event, can't
  drift); a generous 8s `setTimeout` is only a `prefers-reduced-motion` safety net.
- The badge is **keyed by id** (a new announced id remounts → restarts the fade; a same-id
  re-broadcast is a no-op — `setAutoOpened((cur) => cur === msg.id ? cur : msg.id)`).

### Other tasks
- **Task 3 (webindex passthrough):** `{ ...meta }` already carried these fields, but added a
  `sessionSlice(meta, running)` helper that **normalizes** `statusOverride` (→ null),
  `starred` (→ false), `livePorts` (→ []) so **dormant rows always expose the keys** for P3/P11
  even when an older meta.json omits them. Used in both `rebuildWebIndex` and `reindexSession`.
- **STATUS_RANK carry-forward (P3 hand-off):** replaced the stale
  `needs-you/working/active/idle/stopped/exited` rank with the six-state enum mirrored EXACTLY
  from the canonical `web/src/lib/status.ts` (`needs-you:5, working:4, new:3, error:2, idle:1,
  inactive:0`), default `inactive`, falling through safely for unmapped values. Empty-feature
  rollups now report `inactive` (was `idle`), per §2a (dormant feature = inactive).
- **Task 4 (ArtifactCard):** extracted `web/src/components/ArtifactCard.tsx` implementing the
  frozen `ArtifactCardProps` (+ an optional `scopeLine`), preserving the exact Gallery testids
  (`gallery-card-/thumb-/badge-<session>/<slug>`), the thumb→type-badge degrade (owns its own
  `onError` fallback state), and a LIVE badge for `type:'url'`. `GalleryPage.tsx` now renders
  `<ArtifactCard>` instead of inline markup.

## Files touched
- `lib/artifacts/serve.js` — §4b base-href + leading-slash rewrite for served HTML entries.
- `lib/vault/webindex.js` — STATUS_RANK six-state fix + `sessionSlice` normalization
  (starred/statusOverride/livePorts) + `inactive` dormant-feature default.
- `skills/tower-user/skills/tower-artifact/SKILL.md` — co-location authoring note (§4b case a).
- `web/src/components/ArtifactCard.tsx` — NEW shared card.
- `web/src/pages/GalleryPage.tsx` — render `<ArtifactCard>`; drop inline markup + `failedThumb`.
- `web/src/components/tabs/ArtifactsTab.tsx` — keyed badge + `onAnimationEnd` unmount + same-id
  no-op.
- `web/src/styles/index.css` — `fadeOut` keyframe fades earlier + holds.
- `test/e2e/artifacts-rehydration.spec.js` — NEW §4a round-trip regression guard.
- `test/e2e/artifacts-ui.spec.js` — NEW §4b multi-file preview test (relative + root-relative CSS
  apply through the iframe, after a restart).

## Reviews
- **Spec-compliance review (fresh sub-agent):** `SPEC_OK`. All Tasks 1–5 covered, no scope creep
  (scopeLine + LIVE-badge testid are within §4d intent), frozen `ArtifactCardProps` honored.
- **Code-quality review (fresh sub-agent):** found one real correctness defect — the injected
  `<base href>` regressed co-located relative refs for a SUB-DIR HTML entry. **Fixed** by gating the
  §4b transform on a top-level entry (`!entry.includes('/')`) + tightening the rewrite boundary to
  skip `data-href`/`data-src`. Re-verified: artifacts.spec.js:178 (nested `pages/x.html` sub-page)
  stays green and keeps `text/html`. Two nice-to-haves (author-declared `<base>` double-inject;
  readFileSync caveat) noted as comments, not fixed (rare / non-issue for skill-authored HTML).

## e2e results (isolated, in-lane — full suite runs at the wave gate)
- `artifacts-ui.spec.js` — **9/9 pass**, incl. the previously-failing `:99` fade test and the new
  §4b multi-file test.
- `artifacts-rehydration.spec.js` — **1/1 pass** (§4a round-trip).
- `gallery.spec.js` — **7/7 pass** (ArtifactCard refactor; testids intact).
- `artifacts.spec.js` (**11/11**) + `artifacts-v2.spec.js` (**7/7**) — pass (HTML rewrite + gate
  compatible with served-bytes assertions; multi-file relative resolution intact).
- web typecheck (`cd web && npx tsc -p tsconfig.json --noEmit`) clean; `npm run build` green;
  `node -e require(webindex/serve)` → ok.

## REVIEW-ME
- **§4a confirmed cause:** backend promotion is durable; promoted artifacts rehydrate
  deterministically against the stable dormant id. The only loss path is *never-registered*
  staging (POST + hook both failed), which was never indexed even pre-restart → outside §4a's
  symptom. Round-trip e2e added as a guard; orphan-reconciler flagged as a recommendation, **not
  built** (scope + wave-isolation).
- **§4b confirmed cause:** case (b) root-relative refs (server already co-locates the whole bundle
  via `promoteBundle` rename). Fixed server-side (base-href + leading-slash rewrite, id-keyed).
- **Fade cause:** narrow opacity-<0.2 window (last ~10% of a 3s animation) vs. `expect.poll`
  exponential backoff + an unmount timer coupled to the timeline. Fixed: earlier+held fade,
  `onAnimationEnd` unmount, id-keyed no-op on same-id re-broadcast.
- **Test-count delta for the gate:** baseline was **216/1**. P5 fixes the 1 failing test AND adds
  **2** new tests (the §4b multi-file case in `artifacts-ui.spec.js` + the whole
  `artifacts-rehydration.spec.js`). So the gate should expect **~218 passing / 0 failing** for the
  artifact-related set, not 216 — the higher count is the 2 additions, not a discrepancy.
- **webindex blast-radius (de-risked, not just artifact specs):** the STATUS_RANK six-state fix +
  the `idle→inactive` dormant-feature default feed `Feature.status`, consumed beyond artifacts. Ran
  `lifecycle-status.spec.js` (11 incl. §2a/§2e/§5c star + §4e livePorts restart), `status-working.spec.js`,
  and `feature-board.spec.js` in isolation — **all green** (these directly exercise the rollup AND
  the `sessionSlice` starred/livePorts passthrough across a restart).
- **Not committed** (wave isolation — orchestrator commits at the boundary). Did NOT touch
  `lib/artifacts/index.js`, `lib/artifacts/meta.js`, `server/routes/artifacts.ts`,
  `hooks/post-tool-use-artifact.sh`, or `ArtifactViewer.tsx` (the §4a backend was already durable
  and the §4b fix lives in `serve.js`; the iframe already points at the correct entry URL).

# P5 — §4a/§4b Artifacts rehydration + HTML preview + shared ArtifactCard — Implementation Plan

> **For the plan-lead (wave-execution):** **NO TDD, but §4a/§4b are REPRO-FIRST** — use
> `superpowers:systematic-debugging`: reproduce the failure and confirm WHICH root cause before fixing.
> **Parallel Wave 3** — verify your own files only (you own `webindex.js` this wave), do NOT run the
> whole-project typecheck/full suite, do NOT commit. Post-P1 names are `TOWER_*` / `mcp__tower__*`.

**Goal:** Make promoted artifacts deterministically rehydrate after a server restart, make multi-file
HTML artifacts load their co-located CSS/assets in preview, extract a reusable `<ArtifactCard>`, surface
`starred`/`statusOverride` on web.json session entries (for P3/P11), and fix the one known baseline
failure (`artifacts-ui.spec.js:99` auto-opened badge).

**Architecture:** Boot's `rebuildWebIndex()` already walks the promoted store via `indexArtifactStore`;
the bug is a *runtime linkage break* (most likely staging-never-promoted). Fix promotion durability +
prove rehydration with a round-trip e2e. HTML assets resolve via a server-injected
`<base href="/api/artifacts/file/<id>/<slug>/">` + leading-slash rewrite, plus an authoring rule that
co-locates the referenced asset set.

**Tech Stack:** CommonJS artifact libs, Express routes, bash hook, Claude skill, React.

## Files
- Modify: `lib/artifacts/index.js`, `lib/artifacts/serve.js`, `lib/artifacts/meta.js`,
  `lib/vault/webindex.js`, `server/routes/artifacts.ts`, `hooks/post-tool-use-artifact.sh`,
  `skills/tower-user/skills/tower-artifact/SKILL.md`,
  `web/src/components/ArtifactViewer.tsx`, `web/src/components/tabs/ArtifactsTab.tsx`,
  `web/src/pages/GalleryPage.tsx`
- Create: `web/src/components/ArtifactCard.tsx`

---

### Task 1: §4a — reproduce the rehydration break, then make promotion durable
**Files:** `lib/artifacts/index.js`, `lib/vault/webindex.js`, `server/routes/artifacts.ts`.

- [ ] **Step 1: Reproduce (systematic-debugging).** Write a throwaway script / use the e2e helper to:
  create a session, seed + `POST /api/artifacts` (promote), stop the server, restart, reopen the
  session, `GET /api/artifacts?session=<id>`. Observe whether the artifact returns. Determine which
  spec-§4a cause holds: (1) **staging-not-promoted** (only `sessions/<id>/artifacts/` exists, which boot
  does NOT scan) — *most likely*; (2) **session-id instability on reopen** (reopened id ≠ `createdBy`,
  so the `refs` filter misses — but CLAUDE.md says dormant reopen reuses the id; verify); (3) **client
  fetch** (tab doesn't re-fetch — verify it keys on `sessionId`). Record the finding in REVIEW-ME.
- [ ] **Step 2: Fix the broken link.** Whichever it is, the durable invariant to enforce: *a registered
  artifact has a promoted `vault/artifacts/<id>/meta.json` with `refs` including its session, and
  `rebuildWebIndex()` re-reads it on boot.* Likely fixes: ensure `POST /api/artifacts` promotion
  actually runs and persists (don't leave a staging-only bundle); ensure `indexArtifactStore` copies
  `refs`/`createdBy`/`features` (webindex ~L59 region); ensure reopen preserves the registry id so
  `refs.includes(session)` still matches.
- [ ] **Step 3: Verify with a round-trip e2e** (this is the acceptance): create artifact → restart
  server → reopen session → artifact appears in `GET /api/artifacts?session=<id>`. Add it to
  `test/e2e/artifacts.spec.js` (or a new `artifacts-rehydration.spec.js`). Boot-restart is supported by
  the test helper (start/stop/start against the same vault dir).

### Task 2: §4b — multi-file HTML preview assets
**Files:** `lib/artifacts/serve.js`, `skills/tower-user/skills/tower-artifact/SKILL.md`, `web/src/components/ArtifactViewer.tsx`.

- [ ] **Step 1: Reproduce** with a multi-file bundle: an artifact whose `index.html` references
  `style.css` (relative) AND `/style.css` (root-relative) AND an `assets/x.png`. Register → restart →
  preview. Confirm which dominates: **(a)** assets never staged into the bundle (404 because
  `promoteBundle` never moved them), or **(b)** root-relative refs resolving to the server root.
- [ ] **Step 2: Server-side base + rewrite (covers case b).** In the artifact **file route** (the
  `serve.js` handler that returns an entry), when the served entry is `*.html`, inject
  `<base href="/api/artifacts/file/<id>/<slug>/">` right after `<head>` (or at the top if no head) and
  rewrite leading-slash local refs (`href="/x"`/`src="/x"` → `href="x"`/`src="x"`, but NOT `//host` or
  `http(s)://`). This makes both the panel iframe and the gallery drawer resolve co-located assets.
- [ ] **Step 3: Authoring co-location (covers case a).** Update the artifact skill (`tower-artifact`)
  so that when it writes an HTML artifact it stages the **whole referenced asset set** alongside the
  entry (the css/img it links). And/or make `promoteBundle` move the entire bundle dir (not just the
  entry) — verify it already does; if it only moves the entry, fix it to move the dir.
- [ ] **Step 4:** Leave the iframe `sandbox` as-is per spec (co-located relative assets already
  resolve); the base-href is the safety net. Verify `ArtifactViewer.tsx` still points the iframe at
  `/api/artifacts/file/<id>/<slug>/<entry>`.
- [ ] **Step 5: Verify** with a multi-file repro artifact through register → restart → preview: the
  `<h1>` and the CSS-driven style both apply. Add an e2e (extend `artifacts-ui.spec.js` or
  `artifacts-v2.spec.js`).

### Task 3: webindex passthrough of starred / statusOverride (courtesy for P3 & P11)
**Files:** `lib/vault/webindex.js`.

- [ ] **Step 1:** Where the session slice is built for `web.json` (the per-session entry in
  `rebuildWebIndex`/`reindexSession`), copy `meta.starred` and `meta.statusOverride` (and `livePorts`)
  onto the entry alongside the existing fields, so **dormant** rows carry them. (P3 writes these to
  `meta.json`; P11 reads them for the ★ cluster.) Keep it a minimal additive copy.
- [ ] **Step 2: Verify** `node -e "require('./lib/vault/webindex.js'); console.log('ok')"` → `ok`.

### Task 4: Extract the shared `<ArtifactCard>` (§4d groundwork)
**Files:** Create `web/src/components/ArtifactCard.tsx`; Modify `web/src/pages/GalleryPage.tsx`.

- [ ] **Step 1:** Extract the Gallery's thumbnail-card markup into `ArtifactCard.tsx` implementing the
  frozen `ArtifactCardProps` from `web/src/types.ts` (thumbnail tile; degrade to a type-badge card when
  `thumb` is null; LIVE badge for `type:'url'`). Keep the existing testids the Gallery test relies on
  (check `test/e2e/gallery.spec.js` for the card/thumbnail testids and preserve them).
- [ ] **Step 2:** Make `GalleryPage.tsx` render `<ArtifactCard>` instead of inline markup. (P13/P14
  consume the same component later — do NOT change their files here.)
- [ ] **Step 3: Verify** `(cd web && npx tsc -p tsconfig.json --noEmit)` → clean and `gallery.spec.js`
  selectors still resolve (run that one spec if it boots cleanly in isolation).

### Task 5: Fix the known baseline failure (artifacts-ui.spec.js:99)
**Files:** `web/src/components/tabs/ArtifactsTab.tsx`.

- [ ] **Step 1: Reproduce** `npx playwright test test/e2e/artifacts-ui.spec.js:99`. The
  `artifacts-autoopened` badge stays at opacity 1 instead of fading < 0.2 within 6s. Likely cause: a
  repeated `artifact` frame (e.g. a thumbnail-render re-broadcast) re-sets `autoOpened`, restarting the
  CSS `fadeOut` animation and clearing/resetting the 3s unmount timer — so it never fades. Confirm.
- [ ] **Step 2: Fix robustly.** Make the indicator deterministically fade/unmount regardless of repeat
  frames: e.g. only (re)start the badge when `msg.id` actually differs from the currently-shown
  `autoOpened`, and drive the unmount from a single stable timer (or animation `onAnimationEnd`) that
  isn't reset by re-renders. Ensure the element reaches opacity < 0.2 (then unmounts) within the test
  window even if a second same-session `artifact` frame arrives.
- [ ] **Step 3: Verify** `npx playwright test test/e2e/artifacts-ui.spec.js` → all pass (this clears the
  one known baseline failure; the wave-boundary gate then expects a fully green suite from here on for
  the artifacts file set).

## REVIEW-ME guidance
- Record the confirmed §4a and §4b root causes (which of the enumerated candidates) — the spec asks for
  repro-first; this is the audit trail.
- If `promoteBundle` already moves the whole dir and ids are stable, the §4a break may be subtler
  (e.g. an exception swallowed in the POST promotion path) — document what you actually found.

## Self-review
- Round-trip rehydration e2e passes; multi-file HTML preview loads assets; `ArtifactCard` reused by
  Gallery with testids intact; webindex carries starred/statusOverride/livePorts; the
  `artifacts-ui.spec.js:99` baseline failure is fixed (no regressions to the other artifact specs).

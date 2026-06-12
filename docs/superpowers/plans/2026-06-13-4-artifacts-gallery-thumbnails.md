# Artifacts · Global Gallery · Thumbnails — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.
> **Testing:** e2e ONLY (Playwright + ws; `cat` CMD; hermetic temp vault; **recorded fixtures for thumbnails — never headless-render in the suite**). NO TDD, NO unit tests.
> **Depends on:** Plan 1 (§0 — `web.json`, flat `sessions/<id>/artifacts/<slug>/<entry>`, `ARTIFACT_RE`, `reindexSession`) + Plan 3 (`ArtifactViewer` shared component, Gallery nav slot, Slate theme). **Reference Plan-1 §0; do not restate.**

**Goal:** Make artifacts **multi-type** (html · md · json · svg · image, not HTML-only), render a cached **type-aware `thumb.png`** per artifact via headless Playwright (degrading gracefully when unavailable), rewrite the per-layer roll-ups for the flat layout, and add the **global Artifact Gallery** view (facet sidebar + thumbnail grid + shared overlay drawer) backed by `web.json.artifacts{}`.

**Architecture:** Widen registration + index detection to any supported `entry` and record its `type`. On `POST /api/artifacts`, after registering, render the artifact through the same type-aware page the viewer uses, headless, into `thumb.png` beside the entry (one render per registration; gate on Playwright availability, degrade to no-thumb). `GET /api/artifacts` (no `session`) serves the gallery feed from `web.json.artifacts{}`. The Gallery page is a facet sidebar + thumbnail grid; clicking a thumb opens the **Plan-3 shared `ArtifactViewer`** in an overlay drawer. Roll-ups (`rollup.js`) rewritten for flat paths at feature/project/root levels.

**Tech Stack:** Same as Plans 1–3; Playwright graduates to a runtime dep (gated/optional).

---

## 1. Contracts produced/extended here

### 1.1 Artifact type detection

```
SUPPORTED = { '.html':'html', '.htm':'html', '.md':'md', '.markdown':'md',
              '.json':'json', '.svg':'svg',
              '.png':'image','.jpg':'image','.jpeg':'image','.gif':'image','.webp':'image' }
typeOf(entry) = SUPPORTED[ext(entry)] || null      // null ⇒ unsupported, reject
```

`web.json.artifacts[key]` (key = `<sessionId>/<slug>`, §0.6) = `{ key, session, slug, entry, type, title, path, thumb?:'thumb.png'|null, created }`.

### 1.2 Widened `ARTIFACT_RE` / disk detection

Flat path: `sessions/<id>/artifacts/<slug>/<entry>`. Detection in `webindex.js` no longer matches only `index.html`. Rule: for each `sessions/*/artifacts/*/` dir, the registered `entry` comes from (in order):
(a) **the entry recorded in the prior `web.json` on disk** (`webindex.js` reads the previous `web.json` before overwriting it) **if that file still exists** — this makes a cold `rebuildWebIndex()` **idempotent** for a multi-file mixed-type slug (e.g. a registered `report.md` that also happens to contain a stray `index.html` must not silently flip to `index.html` on rebuild);
(b) else the in-memory transient `titleFor` record if present;
(c) else `index.html` if it exists;
(d) else the first file whose `typeOf` is non-null, **excluding `thumb.png`**.
Record `type`. `ARTIFACT_RE` becomes a dir-level scan, not a single-file regex; keep `ARTIFACT_DIR_RE = /sessions\/([^/]+)\/artifacts\/([^/]+)\/$/` plus the entry-pick logic. `thumb.png` is never the entry (excluded in (d)).

### 1.3 Registration (`POST /api/artifacts`)

Body `{ session, slug, entry?, title?, source }` (project/feature no longer required — derived from the session's flat meta). `entry` defaults to `index.html`; must satisfy `typeOf(entry)!==null` and exist on disk. Path-traversal guards unchanged (no `/ \ . ..` in `session`/`slug`/`entry`; resolved dir stays inside `sessions/<id>/artifacts/`; symlink-escape guarded via `realpathSync`). On success: `reindexSession(session)` + write web index, regenerate roll-ups, **render thumbnail (§3)**, broadcast `artifact` frame (now carrying `entry,type`).

### 1.4 Gallery feed (`GET /api/artifacts`)

- `GET /api/artifacts?session=<id>` → unchanged single-session list (Plan 3 pills) — now includes `entry,type,thumb`.
- `GET /api/artifacts` (no `session`) → **gallery feed**: every artifact from `web.json.artifacts{}`, each `{ key, session, slug, entry, type, title, thumb, created, project, feature, tags }` — `project/feature/tags` resolved from the session meta at feed time (`tags` = the owning session's `meta.tags[]`; the artifact record itself stores no tags, keeping the index lean). This carries all four spec facets (**feature · project · session · tag**) plus `type`.
- `GET /api/artifacts/file/<session>/<slug>/<entry...>` → raw bytes (flat path; no project/feature segments). Content-Type by extension.
- `GET /api/artifacts/thumb/<session>/<slug>` → the cached `thumb.png` (404 if none → UI shows a type-badge card).

---

## 2. Multi-type registration + indexing

**Files:** Modify `lib/artifacts/index.js`, `lib/vault/webindex.js`, `lib/artifacts/serve.js`, `server/routes/artifacts.ts`.

- [ ] **Step 1 — `index.js`:** `validate()` accepts any `entry` with `typeOf(entry)!==null` (default `index.html`); record `type`. `registerArtifact` returns `{…record, type, thumb:null}`; project/feature derived from `readSessionMeta(session)` (not required in body). Keep path guards.
- [ ] **Step 2 — `webindex.js`:** replace the `index.html`-only artifact walk with the §1.2 dir-scan + entry-pick + `typeOf`. Populate `artifacts[key]={key,session,slug,entry,type,title,path,thumb,created}`. Orphan-reconcile drops entries whose entry file vanished (thumb.png alone is not an artifact).
- [ ] **Step 3 — `serve.js`:** add the flat routes (§1.4): `GET /api/artifacts` gallery feed, `GET /api/artifacts/file/<session>/<slug>/<entry...>`, `GET /api/artifacts/thumb/<session>/<slug>`. Keep `?session=` single-session. Drop the old project/feature URL segments.
- [ ] **Step 4 — `artifacts.ts` route:** wire registration → reindex → rollups → thumbnail (§3, fire-and-forget, never blocks the 201) → broadcast `{type:'artifact', session, slug, entry, type, title}`.

## 3. Thumbnails — type-aware, headless, degrade-safe

**Files:** Create `lib/artifacts/thumbnail.js`; wire into `server/routes/artifacts.ts`.

- [ ] **Step 1 — render page:** `renderHtmlFor(artifactDir, entry, type)` returns the HTML to screenshot: `html`→load the entry file directly; `md`→wrap rendered markdown in a minimal light page; `json`/code→`<pre>` mono; `svg`/image→inline in a light frame. (Same type-aware rendering the pill viewer uses — keep a single source-of-truth template.)
- [ ] **Step 2 — `renderThumbnail(session, slug)`:** resolve `artifactDir(session,slug)` + entry/type from the web index; **gate on Playwright availability** (`optionalRequire('playwright')`; if missing or launch throws → return `{ok:false}` and leave `thumb:null`). Else launch chromium headless, set a fixed viewport (e.g. 1000×700, deviceScaleFactor 1), `page.setContent`/`goto file://`, screenshot a clipped region → `thumb.png` (atomic temp+rename) beside the entry; patch `web.json.artifacts[key].thumb='thumb.png'`. **One render per registration.**
- [ ] **Step 3 — degrade backstop (§17):** any failure (no Playwright, launch error, timeout) → log once, `thumb:null`; the gallery/pills render a type-badge metadata card. Never throw into the request path. Record this as the spec's thumbnail backstop.
- [ ] **Step 4 — env gate for tests:** honor `FLEET_DISABLE_THUMBNAILS=1` (skip rendering entirely) so the e2e suite never launches a browser for thumbnailing; tests assert the degrade path + serving a **fixture** `thumb.png` placed on disk.

## 4. Flat per-layer roll-ups (`lib/artifacts/rollup.js`)

**Files:** Rewrite `lib/artifacts/rollup.js` for the flat layout.

- [ ] **Step 1:** `regenerateRollups()` emits static `file://`-openable **Slate-chrome** `index.html` at three levels using `web.json` (not nested dirs). **One file location per level (no contradiction):**
  - **feature** → `features/<fid>/feature.index.html` (sessions of the feature → their artifacts).
  - **project** → `assets/rollups/project-<pseg>.index.html` (no `projects/<pseg>/` folder exists in the flat layout; `assets/rollups/` avoids polluting memory dirs).
  - **root** → `vault/index.html` (everything, grouped project → feature → session) — **keeps the existing location** (`rollup.js` already writes `VAULT_ROOT/index.html`, already graphify-ignored as `index.html`). Do **not** also write `assets/rollups/root.index.html`.
- [ ] **Step 2:** left-nav tree + right `<iframe name="art">` (2px `--border-2` frame); counts / recency / grouping per §8. All agent-derived text HTML-escaped (`esc`). `.graphifyignore` (Plan 1 `policy.js`) already lists `**/*.index.html` + `index.html`; **add `assets/rollups/**`**. **Also widen the artifact ignore for multi-type:** Plan 1 set `sessions/*/artifacts/*/index.html` (HTML-only) — with multi-type entries (`note.md`/`data.json`/`pic.svg`) a non-HTML entry would leak into graphify, so **broaden it to `sessions/*/artifacts/**`** in `policy.js#GRAPHIFYIGNORE_LINES` (this Plan-4 change updates Plan 1's line).
- [ ] **Step 3:** thumbnails optional in the roll-ups (link to `thumb.png` when present, else a type badge).

## 5. Global Artifact Gallery view (`web/src/pages/GalleryPage.tsx` — new)

**Files:** Create `GalleryPage.tsx`; mount in `App.tsx` Gallery slot (Plan 3 stub → real); reuse Plan-3 `ArtifactViewer`.

- [ ] **Step 1 — layout (§10.1):** **facet sidebar + thumbnail grid**. Facets (with counts): **feature · project · session · tag** (the four spec §8/§10 facets) **+ type** (named in §10.1). Title **search** + **recency** sort. Feed from `GET /api/artifacts` (gallery; the feed carries `feature/project/session/tags/type/created`). Thumbnails = `GET /api/artifacts/thumb/<session>/<slug>` (2px light frame per Appendix A); missing thumb → type-badge card (degrade). (Spec note: §8/§10 list facets feature/project/session/tag; §10.1's per-page line adds type — we provide **all five** rather than silently dropping session+tag.)
- [ ] **Step 2 — overlay drawer:** clicking a thumbnail opens an **expandable drawer from the right** (dim scrim, on top) showing the artifact in the **shared `ArtifactViewer`** (Plan 3). `⤢ expand` widens it; `open in session ↗` jumps (activate the session + select its feature). **This drawer is the shared viewer reused everywhere** — wire the Plan-3 feature/project Artifacts tabs to open the same drawer.
- [ ] **Step 3 — empty state:** no artifacts → Slate empty card. Replaces the Plan-3 "coming soon" stub.

## 6. Produced Interfaces

- `web.json.artifacts[key]` gains `entry,type,thumb` (Plan 1 schema, finalized here).
- REST: `GET /api/artifacts` (gallery), `GET /api/artifacts/file/<session>/<slug>/<entry...>`, `GET /api/artifacts/thumb/<session>/<slug>`, `POST /api/artifacts` (multi-type body).
- `lib/artifacts/thumbnail.js`: `renderThumbnail(session, slug)` (gated/degrade-safe).
- `GalleryPage` + the shared overlay drawer (reused by feature/project Artifacts tabs).

## 7. E2E Test List (Playwright + ws; `cat` CMD; **fixture thumbnails, `FLEET_DISABLE_THUMBNAILS=1`**)

Create: `test/e2e/artifacts-multitype.spec.js`, `test/e2e/gallery.spec.js`, `test/e2e/thumbnails-degrade.spec.js`, `test/e2e/rollups-flat.spec.js`. Update existing `artifacts.spec.js`/`artifacts-ui.spec.js` for flat URLs + multi-type.

1. **multi-type registration** — write fixture artifacts of each type into `sessions/<id>/artifacts/<slug>/` (`index.html`, `note.md`, `data.json`, `pic.svg`); `POST /api/artifacts {session,slug,entry}` for each → `web.json.artifacts[key].type` is html/md/json/svg respectively; unsupported `entry` (`.exe`) → 400.
2. **entry default + pick** — register with no `entry` where `index.html` exists → `entry:'index.html'`; a slug dir with only `note.md` (no index) → rebuild picks `note.md`, type `md`. `thumb.png` alone is never treated as the entry.
3. **flat serving** — `GET /api/artifacts/file/<session>/<slug>/index.html` returns the bytes + `text/html`; a `.json` entry returns `application/json`. Old project/feature-segment URL is gone.
4. **gallery feed** — `GET /api/artifacts` (no session) lists every artifact across 2 sessions/2 features with `{type,title,thumb,project,feature,session,tags,created}`; counts for **all** facets (feature/project/session/tag/type) derivable; `tags` reflect the owning session's `meta.tags[]`.
5. **thumbnails degrade** (`thumbnails-degrade.spec.js`, `FLEET_DISABLE_THUMBNAILS=1`) — `POST /api/artifacts` returns 201 with `thumb:null`; `GET /api/artifacts/thumb/...` → 404; gallery/pills show a type-badge card (no crash). Then place a **fixture `thumb.png`** on disk + reindex → `thumb` serves the PNG (200, `image/png`). **Note:** this exercises the env-disabled branch; the Playwright-absent/launch-throws branch (§3 Step 2/3) is covered by **code inspection + the shared degrade path** (the suite must never headless-render), not an independent live test.
6. **gallery UI** (`gallery.spec.js`, browser) — Gallery view shows a thumbnail grid; **facets feature/project/session/tag/type** filter the grid (counts match); title search filters; **recency sort** orders two artifacts with different `created` newest-first (and toggling sort reorders); clicking a thumb opens the right overlay drawer rendering the artifact in the shared viewer; `open in session ↗` activates the session + selects its feature. Missing-thumb card renders the type badge.
7. **drawer reuse** — opening an artifact from the feature Artifacts tab and from the gallery opens the **same** drawer/viewer component (assert one drawer in the DOM).
8. **flat roll-ups** (`rollups-flat.spec.js`) — after registrations, `features/<fid>/feature.index.html`, `assets/rollups/project-<pseg>.index.html`, and `vault/index.html` (root — the ONLY root file; no `assets/rollups/root.index.html`) exist, are `file://`-openable HTML with escaped titles + a 2px-framed iframe. `.graphifyignore` lists `assets/rollups/**` and the widened `sessions/*/artifacts/**` (a `.md` artifact entry is ignored). A `<script>`-y title is HTML-escaped (XSS guard).
8b. **rebuild idempotency for mixed-type slug** — register `report.md` in a slug dir, then add a stray `index.html` to the same dir, then `rebuildWebIndex()` → `entry` stays `report.md`/`type:md` (the persisted entry is preferred, §1.2(a)), not flipped to `index.html`.
9. **broadcast carries type** — registering an artifact emits a `{type:'artifact', session, slug, entry, type}` ws frame; Plan-3 pill auto-opens it via the shared viewer in the correct mode.

## 8. Decisions recorded

- `ARTIFACT_RE` → dir-scan + entry-pick (`ARTIFACT_DIR_RE`) to support multi-type; **persisted entry preferred** (idempotent rebuild for mixed-type slugs), else transient `titleFor`, else `index.html`, else first supported file, **always excluding `thumb.png`**.
- **Gallery facets = feature · project · session · tag (spec §8/§10) + type (§10.1)** — all five provided rather than dropping session/tag (the spec is internally inconsistent; we honor the superset). `tags` sourced from the owning session's `meta.tags[]` at feed time.
- **Roll-up file locations (no contradiction):** feature → `features/<fid>/feature.index.html`; project → `assets/rollups/project-<pseg>.index.html`; **root → `vault/index.html` only** (existing location; no `assets/rollups/root.index.html`).
- `.graphifyignore` gains `assets/rollups/**` and the artifact ignore is **broadened to `sessions/*/artifacts/**`** (multi-type entries) — this Plan-4 change updates Plan-1's HTML-only line.
- `POST /api/artifacts` no longer requires project/feature (derived from session meta).
- Thumbnails gated behind Playwright availability + `FLEET_DISABLE_THUMBNAILS`; degrade to type-badge cards (spec §17 backstop). Tests never headless-render; the Playwright-absent branch is covered by inspection + the shared degrade path, not a live test.
- Gallery drawer = the Plan-3 `ArtifactViewer` (single renderer reused everywhere).

## 9. Self-review checklist

- [ ] Every supported type registers, indexes, serves, and renders (pill + gallery + drawer + thumb-or-badge).
- [ ] Detection no longer hard-codes `index.html`; `thumb.png` never mistaken for the entry; rebuild idempotent for mixed-type slugs (persisted entry preferred).
- [ ] Gallery provides all four spec facets (feature/project/session/tag) + type; `tags` from session meta.
- [ ] Root roll-up is `vault/index.html` only (no double location); `.graphifyignore` covers `assets/rollups/**` + `sessions/*/artifacts/**`.
- [ ] Thumbnail path never blocks/throws into the request; degrade verified by a test.
- [ ] Roll-ups flat, escaped, `file://`-openable, graphify-ignored.
- [ ] Gallery reuses the Plan-3 shared viewer (no second renderer); Slate theme + 2px light frames.
- [ ] Tests use fixtures + `FLEET_DISABLE_THUMBNAILS=1`; no live `claude`, no live browser render.
- [ ] Plan-1 §0 + Plan-3 interfaces referenced, not restated; invariants preserved.

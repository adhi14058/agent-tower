# Feature-First Frontend · Slate Theme — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.
> **Build all UI with the `frontend-design` skill** on the Slate tokens (spec Appendix A).
> **Testing:** e2e ONLY (Playwright browser + ws; `cat` CMD; hermetic temp vault; fixtures). NO TDD, NO unit tests.
> **Depends on:** Plan 1 (§0 contracts — `web.json`, feature/session meta, fid/pseg, scope-as-data REST). Surfaces Plan 2 (`pendingMemory` indicator, 3-layer memory). **Reference Plan-1 §0; do not restate.**

**Goal:** Re-shell the React app around **features** (a feature spans projects): an avatar rail of features + global views, a project-grouped session tree with dormant rows, a feature board, a Projects overview page, a slimmer session menu bar, a right panel of **Artifacts (pill row + type-aware viewer) · Notes · Memory (3-layer + running-log + pending indicator)**, a `⌘K` switcher over features+projects+sessions, the §20 restore flows (dormant rows, reassign, adopt-transcript), all on the new **Slate** theme replacing Phosphor.

**Architecture:** Keep the proven socket/terminal core (one multiplexed `useFleetSocket`; one xterm per session, all mounted, hidden via visibility; attach-once/resume). Re-key the shell from project-first to feature-first: `Rail` lists features + global views; `SessionTree` groups the selected feature's sessions by project; new `FeatureBoard` and `ProjectsPage`. Right panel drops Diff/Cost/Files tabs (data still exists: Diff in the `⋯` menu, Cost on Home/Projects, files via Vault). Slate = new `tokens.css` + `tailwind.config.js` + fonts.

**Tech Stack:** React + TS + Tailwind (Vite → `public/`), xterm.js, IBM Plex Sans + JetBrains Mono.

---

## 1. Theme swap — Slate (do FIRST; everything else renders on it)

**Files:** `web/src/styles/tokens.css`, `web/tailwind.config.js`, `web/src/styles/index.css`, `web/index.html` (font links).

- [ ] **Step 1 — tokens.css:** replace all Phosphor `:root` vars with the Appendix-A Slate tokens verbatim:
  ```css
  --bg-0:#1b2027; --bg-1:#222933; --bg-2:#2b333f; --bg-terminal:#161a20;
  --text-1:#dde3ec; --text-2:#93a0b1; --text-3:#62707f;
  --border-1:#2c343f; --border-2:#3a4452;
  --accent:#62a8ea; --accent-soft:#7fbcf2; --accent-bg:#1a2e44;
  --ok:#6cc18f; --warn:#e0b15c; --err:#e0726f;
  --font-ui:"IBM Plex Sans",system-ui,-apple-system,"Segoe UI",sans-serif;
  --font-mono:"JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,monospace;
  --radius:8px; --gap:14px;
  ```
  Import IBM Plex Sans + JetBrains Mono (Google Fonts `@import` or `<link>` in `index.html`).
- [ ] **Step 2 — tailwind.config.js:** map colors to the vars (`bg-0/1/2`, `bg-terminal`, `text-1/2/3`, `border-1/2`, `accent`, `accent-soft`, `accent-bg`, `ok`, `warn`, `err`); `fontFamily.ui` → var(--font-ui), `fontFamily.mono` → var(--font-mono); `borderRadius.DEFAULT`/`pill`; `gap`/spacing scale opened up (≈14px). Base UI text ~15px, terminal ~13.5px.
- [ ] **Step 3 — index.css:** body uses `--font-ui` (was mono); terminal/code surfaces use `--font-mono`; `--bg-terminal` for the xterm viewport; looser line-heights (≈1.6 UI / ≈1.85 terminal); generous rail/tree/panel padding (Appendix-A component rules). Keep `.term-hidden{visibility:hidden}`. No glow/scanlines.
- [ ] **Step 4 — Terminal.tsx xterm theme:** update the xterm `theme` colors to Slate (`background:#161a20`, `foreground:#dde3ec`, cursor `#62a8ea`, ANSI tuned to the palette), font `JetBrains Mono` ~13.5px.
- [ ] **Step 5 — Cytoscape graph restyle (token swap does NOT reach it):** `web/src/lib/graphElements.ts` **hardcodes Phosphor hex** in a `FALLBACKS` map (`--accent:#4ade80`, `--text-1:#cfe3d6`, …) and literal teal/lime cluster colors, with `token()` falling back to `#4ade80`. Rewrite the `FALLBACKS` map + cluster color ramp to Slate (`--accent:#62a8ea`, `--text-1:#dde3ec`, `--text-2:#93a0b1`, `--err:#e0726f` for faded/superseded, cluster ramp keyed off `--accent`), so the memory graph reads Slate, not Phosphor green. (`vault-editor.css` already uses `var(--*)` and propagates cleanly — no change there; only `graphElements.ts` needs the explicit restyle.) Pre-existing page header comments mentioning "Phosphor" are stale labels — optionally sweep; behavior is governed by the tokens.

> Section labels render like code comments (`# api`, `# 4 artifacts`) in `--text-3` mono. Buttons/pills: 1px border, `--text-2` text, accent border + `--accent-bg` tint on hover/active. Status dots: `--ok` active · `--warn` needs-you/working (working pulses) · `--err` exited/failed.

## 2. Types & data layer (`web/src/types.ts`, small API helpers)

- [ ] **Step 1 — types.ts:** add `Feature { id, name, slug, projects:string[], nextIndex, created, sessionIds:string[], status:SessionStatus }`. Extend `SessionSummary` with `pendingMemory?:boolean`, `pendingCount?:number` (Plan 2, both surfaced by `summarize()`). `MemoryScope` (display) = `'preferences'|'project'|'feature'` (drop `'session'`). `GlobalViewKey` add `'gallery'` (page stubbed here, filled by Plan 4) + `'projects'` already present; rail order: `home·projects·gallery·memory·vault·ops·inbox`. `AppView` add `{kind:'feature', fid}` and **change** the existing project view `{kind:'project', path}` → `{kind:'project', pseg}` (update the existing discriminant — ⌘K and ProjectsPage must follow). Note: `CommandPalette.tsx` lives at `web/src/components/CommandPalette.tsx`.
- [ ] **Step 2 — api helpers:** `getFeatures()` (`GET /api/features`), `getProjects()`, `createFeature(name)`, `moveSession(id, fid)` (body = an **existing fid**, per Plan-1 §0.6a), `listTranscripts(pseg)` (`GET /api/projects/:pseg/transcripts` — **Plan-1-owned**, §20b), `adoptTranscript({fid, project, transcriptId})` (`POST /api/sessions/adopt` — **Plan-1-owned**, §20b). `getMemoryLog(scope, key)` (`GET /api/memory/:scope/log?key=` — **Plan-2-owned** running-log list). Keep existing session/artifact helpers, re-pointed to the new shapes.

## 3. Rail — feature-first (`web/src/Rail.tsx`)

**Files:** Rewrite `Rail.tsx`.

- [ ] **Step 1:** top global-view buttons in order **Home ▦ · Projects ▤ · Gallery ◫ · Memory ◔ · Vault ▤ · Ops ⚒ · Inbox ⚑** (Inbox carries the needs-you badge). Then the **feature avatars** (auto initials + deterministic color from `slug` hash; status dot = rollup of its sessions; needs-you badge). Rail scrolls. Bottom: `+ feature`, `⚙ settings`. `⌘K` opens the switcher.
- [ ] **Step 2:** clicking a feature avatar → `AppView {kind:'feature', fid}` (selects it for the tree). Active feature gets `--accent-bg` tint + accent border. Props: `features`, `activeFid`, `view`, `onView`, `onSelectFeature`, `onAddFeature`, `needsYouCount`.

## 4. Session tree — sessions grouped by project (`web/src/SessionTree.tsx`)

**Files:** Rewrite `SessionTree.tsx`.

- [ ] **Step 1 — feature header:** for the selected feature, render its `projects[]` as repo chips with `# spans N repos · M sessions`. `+ session` opens a picker of which project (cwd) to run in (one of `projects[]` or "attach a repo…" which adds to `projects[]`).
- [ ] **Step 2 — groups:** sessions grouped by project (`# <repo> ▸ sessions`), status dots rolling up **per-project group** and **per-feature** (header). Each session row: status dot, display name `<feature>-<n>`, project badge, `⟳` pending-memory glyph when `pendingMemory`, tag chip, close-×.
- [ ] **Step 3 — dormant rows (§20):** sessions with `running:false`/`status:'stopped'` render with a **distinct dormant indicator** (dimmed text + a slate "○ dormant" dot, not the `--err` exited color). Clicking a dormant row = focus-or-spawn (`POST /api/sessions/:id/resume`); never silently dropped (even thin/no transcript). Keep the existing no-cascade (don't spawn on mere selection of a live row).
- [ ] **Step 4 — keep:** drag/keyboard reorder + per-feature localStorage order. Status colors per Slate (§1).

## 5. Session menu bar (`web/src/SessionMenuBar.tsx`)

**Files:** Rewrite `SessionMenuBar.tsx`.

- [ ] **Step 1:** breadcrumb `feature / project / session` (mono). Editable title (✎ / F2 / `/rename` → `POST /api/sessions/:id/rename`, sets `name_source:'manual'`). Live/reconnecting pill (from `useFleetSocket` connection status). `⟳ N` pending-memory chip when `pendingMemory` (links to Memory tab).
- [ ] **Step 2 — `⋯` menu:** rename · duplicate · close · restart · add-dir · **git diff** (opens a diff drawer/modal using the existing `GET /api/sessions/:id/diff` — moved here from the removed Diff tab) · reveal vault (`reveal` → Vault page at the session folder).

## 6. Right panel — Artifacts · Notes · Memory (`web/src/TabbedPanel.tsx`, tabs)

**Files:** Modify `TabbedPanel.tsx`; rewrite `components/tabs/ArtifactsTab.tsx`, `components/tabs/MemoryTab.tsx`; keep `NotesTab.tsx`. Remove Diff/Cost/Files from the per-session tab set.

- [ ] **Step 1 — tab set:** `TabKey` (panel) = `'artifacts'|'notes'|'memory'` in that order. Remove Diff/Cost/Files registrations from the per-session panel (their components stay in the tree for Plan-independent reuse: Diff → `⋯` git-diff drawer; Cost → Home/Projects; Files → Vault). Record this scope decision.
- [ ] **Step 2 — Artifacts tab = pill row + type-aware viewer:** one **pill per artifact** (scrollable row) from `GET /api/artifacts?session=<id>`; clicking a pill renders the artifact **inline via the shared `<ArtifactViewer entry session slug>` component (defined here, §11)** by type: `.html`→2px-bordered light iframe (`/api/artifacts/file/<session>/<slug>/<entry>` path-encoded), `.md`→rendered markdown, `.json`/code→mono, `.svg`/image→inline. Viewer bar shows filename + render mode. Newest artifact auto-opens on the `artifact` ws frame (keep the "↳ auto-opened" flash). **In Plan 3 the session/feature/project Artifacts tabs render `ArtifactViewer` INLINE — they do NOT depend on the Plan-4 overlay drawer** (Plan 4 later swaps the inline render for the drawer in the gallery + feature/project tabs). The per-session artifact URL path is flat (`<session>/<slug>/<entry>`, no project/feature segments) — align with Plan-1/Plan-4 serving route.
- [ ] **Step 3 — Memory tab = 3 layers + running log:** stacked **preferences → project → feature** (no session), each digest freshness-stamped. **Digest editability vs inv-4 (decision):** the digest is **server-owned and mechanically rebuilt on every `remember`** (`rebuildScopeDigest`), so a raw edit would be clobbered next turn. To honor §10's "editable" *and* inv-4: editing a digest via the vault editor writes a `<!-- pinned -->` marker; `rebuildScopeDigest` **skips a pinned digest** (Plan-2 `digest.js` respects the marker) until the user unpins. The server remains the file writer (PUT goes through the vault route). The running-log itself is edited at the **note** level (which feeds rebuild), the normal path. Feature layer additionally shows a **running-log view** (append-only, newest-first, from **`GET /api/memory/feature/log?key=<fid>`** — the Plan-2 log endpoint, not recall) distinct from the consolidated digest, with `_archive/` collapsible. A **pending-injection indicator** `⟳ N memory updates inject next turn` (`N = pendingCount`) when the active session `pendingMemory` (from `SessionSummary`; live refresh on the `memory` ws frame `pending:true`). `[[links]]` clickable → Vault.

## 7. Feature board (`web/src/pages/FeatureBoard.tsx` — new)

**Files:** Create `FeatureBoard.tsx`.

- [ ] **Step 1 — layout (§10.1):** **project swimlanes × status** — rows = the feature's repos, columns = needs-you / working / idle. Rich cards: last-message snippet (from buffer/last status), cost, last-active, `⟳` pending-memory. Card click → jump to that session.
- [ ] **Step 2 — page tabs `Board · Memory · Artifacts`:** Memory = the cross-session running log + digest (each entry tagged by session); Artifacts = union of the feature's sessions' artifacts (opens the shared viewer/Plan-4 drawer). Board is the default.

## 8. Projects overview page (`web/src/pages/ProjectsPage.tsx` — rewrite)

**Files:** Rewrite `ProjectsPage.tsx`.

- [ ] **Step 1 — master-detail (§10.1):** repo list left (from `GET /api/projects`); right detail with tabs **`Overview · Memory · Artifacts`**. Overview = features touching the repo + recent sessions + cost. Memory = project-scoped memory across all its features (each note tagged with contributing `feature·session`). Artifacts = every artifact in the repo across features/sessions (shared viewer).
- [ ] **Step 2 — §20 adopt/reassign entry points:** "+ session" here offers **(a) reassign a Fleet session** (pick an existing tracked session → `moveSession(id, fid)` with the target **fid**) and **(b) adopt a raw transcript** (`listTranscripts(pseg)` → `GET /api/projects/:pseg/transcripts` lists the project's `*.jsonl` with first-prompt previews + `alreadyFleet`; pick one → `adoptTranscript({fid, project, transcriptId})` → `POST /api/sessions/adopt`). Both endpoints are **Plan-1-owned** (§20b); this step is the UI over them. The adopted session appears **dormant** until opened (focus-or-spawn `claude --resume`).

## 9. Home + ⌘K (`web/src/pages/HomePage.tsx`, `web/src/CommandPalette.tsx`)

**Files:** Modify `HomePage.tsx`, `CommandPalette.tsx`.

- [ ] **Step 1 — Home (§10.1):** uniform dashboard grid — counters strip (needs-you · working · idle · ops) on top, then equal tiles in a 3-col grid (needs-you · working · idle · cost-per-project · today · conflicts). Rolls up across **all features & projects** (sessions + ops). Every row jumps (to feature/session/op).
- [ ] **Step 2 — ⌘K:** searches **features + projects + sessions** (was sessions+projects). Selecting a feature → feature view; a project → Projects page detail; a session → activate + select its feature.

## 10. App wiring + global views (`web/src/App.tsx`)

**Files:** Modify `App.tsx`.

- [ ] **Step 1:** boot fetches `/api/features` + `/api/projects` + `/api/sessions` (live ∪ dormant). Default view: first feature (or Home if none). `AppView` handles `feature`/`project`/`global`. Keep terminals + panel mounted under global overlays (don't dispose).
- [ ] **Step 2:** global views: Home, Projects, **Gallery (stub → "available in artifacts plan"; Plan 4 fills)**, Memory (graph), Vault, Ops, Inbox. Wire Rail `onView`. Keep `useFleetSocket` single socket; subscribe to `renamed/status/tree/exit/op/memory/artifact`.
- [ ] **Step 3:** on `memory` frame with `pending:true` for a session, set its `pendingMemory` in state (drives tree `⟳` + menu chip + Memory indicator). On `tree` frame, refetch sessions/features.

## 11. Produced Interfaces (consumed by Plan 4)

- **Shared artifact viewer** component contract: `<ArtifactViewer entry session slug />` rendering by type (`.html` iframe / `.md` / `.json` / `.svg`/image). Plan 4 reuses this inside the gallery **overlay drawer** and the feature/project Artifacts tabs.
- Rail Gallery nav slot (`GlobalViewKey:'gallery'`) — Plan 4 mounts `GalleryPage` here.
- Slate tokens + tailwind theme — Plan 4's gallery thumbnails/cards inherit them (thumbnails framed 2px light per Appendix A).
- `SessionSummary.pendingMemory/pendingCount`, `Feature` type, `AppView` feature/project kinds.

## 12. E2E Test List (Playwright browser + ws; `cat` CMD; hermetic vault; fixtures)

Create/extend: `test/e2e/slate-theme.spec.js`, `test/e2e/rail-feature-first.spec.js`, `test/e2e/tree-projects.spec.js`, `test/e2e/feature-board.spec.js`, `test/e2e/projects-page.spec.js`, `test/e2e/right-panel-tabs.spec.js`, `test/e2e/memory-ui.spec.js` (update), `test/e2e/dormant-restore-ui.spec.js`, `test/e2e/command-palette.spec.js` (update).

> **Plan 3 owns the suite re-greening (Plan-1 §0.9).** Plans 1–2 `test.skip`-ped the frontend browser specs that asserted the old project-first UI (with reason `'feature-first rewrite — restored in Plan 3'`); the exact skipped-file list is in the Plan-1 commit + PROGRESS.md. **Plan 3 must rewrite/un-skip every one of them** to the feature-first Slate UI — un-skipping is part of Plan 3's green gate (no spec may stay skipped after Plan 3). The new specs below supersede the old assertions; fold old-spec scenarios still in scope into the rewrites.

1. **Slate theme applied** — computed style: `body` font-family resolves to IBM Plex Sans; a terminal/code element resolves to JetBrains Mono; `--accent` is `#62a8ea`; `--bg-0` `#1b2027`. **No Phosphor green (`#4ade80`) anywhere — including the Cytoscape memory graph** (assert the graph's node/accent color is `#62a8ea`, guarding the `graphElements.ts` restyle).
2. **Rail feature-first** — global-view buttons in order Home·Projects·Gallery·Memory·Vault·Ops·Inbox; after creating 2 features, 2 feature avatars appear with initials + status dot; clicking one selects it (tree shows its sessions).
3. **Tree grouped by project** — a feature with sessions in 2 repos shows 2 `# <repo>` groups + a feature header "spans 2 repos · N sessions"; per-group + per-feature status dots; session rows show project badge + `<feature>-<n>` name.
4. **dormant row + resume** (`dormant-restore-ui.spec.js`) — restart server with a dormant session (thin transcript) → tree shows a dormant-styled row (not exited-red); clicking it issues `POST /api/sessions/:id/resume`, spawns one live row (no duplicate). Asserts the §20 "never dropped" + no-cascade behaviors in the UI.
5. **menu bar** — breadcrumb `feature / project / session`; F2/✎ rename posts and flips `name_source:manual`; `⋯` menu lists git diff + reveal vault; git-diff opens a drawer hitting `/api/sessions/:id/diff`.
6. **right panel tab set** — exactly Artifacts·Notes·Memory tabs; Diff/Cost/Files **absent** from the panel.
7. **Artifacts pill viewer** — fixture artifact (md + html) → pills render; clicking the `.md` pill shows rendered markdown + "md" mode; the `.html` pill shows a 2px-bordered iframe; an `artifact` ws frame auto-opens the newest with the "auto-opened" flash.
8. **Memory 3-layer + running log + pending + pinned digest** — seed preferences/project/feature digests + feature notes → tab shows 3 layers (no session), feature running-log newest-first (from `GET /api/memory/feature/log`), `_archive/` collapsible; with a seeded `pending.md` + `pendingMemory:true`/`pendingCount:N` the `⟳ N memory updates inject next turn` indicator shows in the tree row, menu chip, and Memory tab. Editing a digest writes `<!-- pinned -->`; a subsequent `remember` does **not** clobber the pinned digest (asserts the inv-4 reconciliation).
9. **feature board** — project swimlanes × status columns; a needs-you session card sits in the needs-you column of its repo row; card click jumps; page tabs Board·Memory·Artifacts switch; **a fixture artifact actually renders** in the board's Artifacts tab via `ArtifactViewer` (not just tab-switch).
10. **projects page master-detail** — repo list left; selecting a repo shows Overview/Memory/Artifacts (**a fixture artifact renders** in the Artifacts tab via `ArtifactViewer`); "+ session → reassign" calls `moveSession(id, fid)`; "adopt transcript" lists fixture `.jsonl` (via `GET /api/projects/:pseg/transcripts`) and adopts one (`POST /api/sessions/adopt` → a Fleet session with that `transcriptId`, dormant until opened).
11. **Home grid + ⌘K** — counters strip + 3-col tiles; rows jump. ⌘K matches a feature name, a project, and a session and navigates to each.
12. **terminal core intact** — attach-once still holds (switching sessions doesn't re-replay buffer; reconnect sends `resume`); Shift+Enter still sends `\x1b\r`. (Guard against regressions from the reshell.)

## 13. Decisions recorded

- Per-session right panel = Artifacts·Notes·Memory only (spec §10/§10.1). Diff→`⋯` menu, Cost→Home/Projects, Files→Vault. Components retained, just unmounted from the panel.
- Gallery nav slot added here; `GalleryPage` filled by Plan 4 (spec §19 assigns the gallery to Plan 4). Stub renders an empty-state until then.
- Artifact serving URL is flat (`<session>/<slug>/<entry>`); aligned with Plan 1/4 (Plan 4 finalizes the multi-type serving route).
- `ArtifactViewer` factored as a shared component here so Plan 4 reuses it in the drawer (avoids two renderers); in Plan 3 it renders **inline** (no dependency on the Plan-4 drawer), so Plan 3 ships + e2e-passes standalone.
- Dormant indicator is a slate "○ dormant", distinct from `--err` exited.
- **Editable digest vs inv-4:** editing pins the digest (`<!-- pinned -->`) which `rebuildScopeDigest` (Plan 1) skips — honors §10 "editable" without breaking server-owned mechanical rebuild.
- Adopt/reassign endpoints are **Plan-1-owned** (`GET /api/projects/:pseg/transcripts`, `POST /api/sessions/adopt`); Plan 3 is the UI. `moveSession` body = an existing fid.
- Running-log view consumes the Plan-2 `GET /api/memory/:scope/log` (chronological), not the recall route.
- Cytoscape `graphElements.ts` hardcoded Phosphor hex restyled to Slate (the token swap doesn't reach JS-literal colors).
- `AppView` project discriminant changed `path`→`pseg` (existing shape updated, not duplicated).

## 14. Self-review checklist

- [ ] Socket/terminal invariants preserved (one socket; attach-once; resume on reconnect; visibility-hidden; no dispose under overlays; Shift+Enter `\x1b\r`).
- [ ] Slate tokens match Appendix A verbatim; no Phosphor remnants in specs/components.
- [ ] Memory display set = preferences/project/feature (no session); matches Plan 2's distinct write enum.
- [ ] Dormant rows never dropped; resume is focus-or-spawn (no cascade).
- [ ] Every test runs under the browser+ws harness with `cat` CMD + fixtures; no live `claude`.
- [ ] Plan-1 §0 + Plan-2 interfaces referenced, not restated.

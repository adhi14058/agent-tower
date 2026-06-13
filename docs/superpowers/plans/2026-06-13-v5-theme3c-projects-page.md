# Theme 3c — Projects-Page +Session Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the projects page "+ session" actually **spawn** a new session in that repo, and move **reassign / adopt-transcript** to per-target context actions (#11).

**Architecture:** Today `ProjectsPage`'s "+ session" opens a menu with "Reassign a session…" / "Adopt a transcript…" (`ProjectsPage.tsx:150-158`). This plan replaces it: "+ session" spawns a real PTY in the repo (into a feature you pick, default *Unfiled*); the project gets a **context menu** ("New session here", "Adopt transcript…") via the Theme-2a primitive; reassign is already the session-row "Move to feature…" (Theme 2a).

**Tech Stack:** React+TS (`web/src/pages/ProjectsPage.tsx`), Playwright e2e. Depends on Theme 2a (`useContextMenu`). Reuses `apiSpawn` + `adoptTranscript` + `listTranscripts` from the existing API layer.

**Green gate:** `npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build && npm test`

---

## File Structure

**Modify:**
- `web/src/pages/ProjectsPage.tsx` — "+ session" spawns; project context menu (New session here / Adopt transcript…).
- Test: `test/e2e/projects.spec.js`.

---

## Task 1: "+ session" spawns a real session

**Files:**
- Modify: `web/src/pages/ProjectsPage.tsx:150-158` (+ the `doReassign`/`doAdopt` handlers at `:80-106`)
- Test: `test/e2e/projects.spec.js`

- [ ] **Step 1: Write the failing test** (append to `test/e2e/projects.spec.js`)

```javascript
test('projects: "+ session" spawns a real session in the repo (into a chosen feature)', async ({ page }) => {
  const srv = await startServer();
  try {
    // seed a tracked project + a feature
    await post(srv.baseURL, '/api/sessions', { path: process.cwd(), cmd: 'cat', feature: 'Auth' });
    await page.goto(`${srv.baseURL}/#projects`);
    await openFirstProject(page);                    // existing helper: selects the master-list repo
    const before = (await (await fetch(`${srv.baseURL}/api/sessions`)).json()).length;
    await page.getByTestId('project-add-session').click();
    // a feature picker appears (dialog.pick) → choose the existing feature
    await page.getByTestId('dialog-pick-option-Auth').click();   // confirm the real pick test-id during execution
    await expect.poll(async () => (await (await fetch(`${srv.baseURL}/api/sessions`)).json()).length).toBe(before + 1);
  } finally { await srv.stop(); }
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx playwright test test/e2e/projects.spec.js -g "spawns a real session in the repo"`
Expected: FAIL — `project-add-session` opens the reassign/adopt menu, never spawns.

- [ ] **Step 3: Replace the "+ session" menu with a spawn** in `ProjectsPage.tsx` — swap the `:150-158` button+menu for a single button:

```tsx
<button
  type="button"
  data-testid="project-add-session"
  onClick={spawnHere}
  className="font-mono text-xs px-2.5 py-1 rounded-sm border border-border-2 text-text-2 hover:border-accent hover:text-text-1 transition-colors"
>
  + session
</button>
```
and add the `spawnHere` handler (reusing the existing `apiSpawn` import + `dialog`):

```tsx
const spawnHere = async () => {
  if (!project) return;
  const featureName = await dialog.pick({
    title: `New session in ${project.name} — which feature?`,
    options: features.map((f) => ({ value: f.name, label: f.name })),
    allowCreate: true,                                  // type a new feature name → Unfiled default
  });
  if (featureName === null) return;
  const s = await apiSpawn({ path: project.path, name: project.name, feature: featureName || 'Unfiled' });
  onActivateSession?.(s.id);
};
```
Delete the now-unused `addOpen` state, `doReassign`, and `doAdopt` (they move to Task 2's context menu / already exist as the session-row "Move to feature…"). (Confirm `features`, `dialog`, `apiSpawn`, `project`, and an activate callback are in scope — `ProjectsPage` already imports `dialog`/`apiSpawn` for the old flow; thread an `onActivateSession` prop from `App.tsx` if absent.)

- [ ] **Step 4: Run the test + typecheck**

Run: `npx playwright test test/e2e/projects.spec.js -g "spawns a real session in the repo" && (cd web && npx tsc -p tsconfig.json --noEmit)`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add web/src/pages/ProjectsPage.tsx test/e2e/projects.spec.js
git commit -m "feat(web): projects '+ session' spawns a real session (was reassign/adopt menu) (#11)"
```

---

## Task 2: Project context menu (New session here / Adopt transcript…)

**Files:**
- Modify: `web/src/pages/ProjectsPage.tsx`
- Test: `test/e2e/projects.spec.js`

- [ ] **Step 1: Write the failing test** (append) — right-click a project row → Adopt transcript flow

```javascript
test('projects: right-click a repo offers New session here + Adopt transcript…', async ({ page }) => {
  const srv = await startServer();
  try {
    await post(srv.baseURL, '/api/sessions', { path: process.cwd(), cmd: 'cat', feature: 'Auth' });
    await page.goto(`${srv.baseURL}/#projects`);
    await page.getByTestId('project-row-0').click({ button: 'right' });    // confirm the real row test-id
    await expect(page.getByTestId('ctx-item-New session here')).toBeVisible();
    await expect(page.getByTestId('ctx-item-Adopt transcript…')).toBeVisible();
    await page.keyboard.press('Escape');
  } finally { await srv.stop(); }
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx playwright test test/e2e/projects.spec.js -g "right-click a repo offers"`
Expected: FAIL — no context menu on project rows.

- [ ] **Step 3: Wire the project context menu** in `ProjectsPage.tsx` — import `useContextMenu`, build the menu, attach to each project row in the master list:

```tsx
import { useContextMenu } from '../components/ContextMenu';
const openMenu = useContextMenu();

const projectMenu = (p: ProjectSummary) => [
  { label: 'Open', onClick: () => onOpenProject?.(p) },
  { label: 'New session here', onClick: async () => {
      const f = await dialog.pick({ title: `New session in ${p.name}`, options: features.map((x) => ({ value: x.name, label: x.name })), allowCreate: true });
      if (f === null) return; const s = await apiSpawn({ path: p.path, name: p.name, feature: f || 'Unfiled' }); onActivateSession?.(s.id);
    } },
  { label: 'Adopt transcript…', onClick: async () => {
      const transcripts = await listTranscripts(p.pseg);                    // existing API
      const tid = await dialog.pick({ title: 'Adopt a transcript', options: transcripts.map((t) => ({ value: t.id, label: t.title || t.id })) });
      if (!tid) return;
      const feature = await dialog.pick({ title: 'Into which feature?', options: features.map((x) => ({ value: x.name, label: x.name })), allowCreate: true });
      if (feature === null) return;
      await adoptTranscript({ feature: feature || 'Unfiled', project: p.pseg, transcriptId: tid, cwd: p.path });
    } },
];
```
Attach to each master-list row: `onContextMenu={(e) => openMenu(e, projectMenu(p))}` and `data-testid={`project-row-${i}`}`. (Reuse the existing `listTranscripts`/`adoptTranscript` imports from the old `doAdopt`.)

- [ ] **Step 4: Run the test + full gate**

Run: `npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add web/src/pages/ProjectsPage.tsx test/e2e/projects.spec.js
git commit -m "feat(web): project context menu — New session here + Adopt transcript (#11)"
```

---

## Self-Review

**Spec coverage (§3.3):**
- "+ session" spawns a real PTY into a chosen feature (default Unfiled) → Task 1. ✓
- Reassign → session-row "Move to feature…" → already shipped in Theme 2a (`sessionMenu`). ✓
- Adopt transcript → project context menu → Task 2. ✓
- The overloaded "+session → reassign/adopt" menu removed → Task 1 (deletes the menu + handlers). ✓

**Placeholder scan:** none. Execution-time confirmations: `ProjectsPage` props/imports (`features`, `dialog`, `apiSpawn`, `listTranscripts`, `adoptTranscript`, an `onActivateSession`/`onOpenProject`), and the real master-list row + dialog-pick test-ids.

**Type consistency:** `apiSpawn({ path, name, feature })` and `adoptTranscript({ feature, project, transcriptId, cwd })` match their existing call sites; `projectMenu`/the spawn handler return/use the same `ProjectSummary` shape; menu items are `MenuItem[]` (Theme-2a).

# Control Tower — Refactor & Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the 11 reported Control Tower defects — modal dialogs, full-width global views, projects nav, a `working` status, real Notes/Files tabs, any-format vault viewing, move-session, friendly empty states, and a small-UI sweep.

**Architecture:** Frontend = React+TS+Tailwind in `web/`, built by Vite into `public/`. Server = `server.js` + `lib/*`. Global views become an **opaque full-main-area overlay** so the terminal column stays mounted (attach-once invariant) but is hidden. A new `DialogProvider` replaces native dialogs. A `working` status is driven by a new `UserPromptSubmit` hook plus a server idle-sweep for the `idle`/backgrounded state.

**Tech Stack:** React 18, TypeScript, Tailwind, xterm.js, Toast UI Editor, Express, node-pty, Playwright (e2e-only — **no TDD, no unit tests**, per CLAUDE.md).

**Testing model:** Each task implements the change, then adds/extends a Playwright spec under `test/e2e/`, runs it, and commits. UI specs run `npm run build` in `beforeAll` (see existing specs) and boot the real server via `test/helpers/server.js`. Theme color constants reused from specs: `ACCENT = rgb(74, 222, 128)`, `TEXT_3 = rgb(92, 117, 103)`.

**Conventions to honor:**
- Never unmount a `<Terminal>` (double-replays scrollback). Hide, don't remove.
- Every button: 1px border, mono, accent-on-hover, no fill.
- Server stays bound to `127.0.0.1`; no API key; never `claude -p`.
- All structural disk writes go through `lib/vault/atomic.js`.

---

## File Structure

**New files**
- `web/src/components/Modal.tsx` — focus-trapped modal primitive.
- `web/src/components/DialogProvider.tsx` — context + imperative `alert/confirm/prompt/pick`.
- `web/src/hooks/useDialog.ts` — consumer hook.
- `web/src/pages/ProjectsPage.tsx` — full-page projects grid (global view `projects`).
- `web/src/components/tabs/NotesTab.tsx` — per-session markdown scratchpad.
- `web/src/components/tabs/FilesTab.tsx` — per-session cwd file browser (read-only).
- `lib/sessionFiles.js` — safe list/read rooted at a session's cwd.
- `test/e2e/dialogs.spec.js`, `test/e2e/projects-nav.spec.js`, `test/e2e/status-working.spec.js`, `test/e2e/notes-files.spec.js`, `test/e2e/vault-formats.spec.js`, `test/e2e/move-session.spec.js`.

**Modified files**
- `web/src/App.tsx` — layout wrapper, opaque full-width overlay, `projects` route, dialog usage, empty states.
- `web/src/main.tsx` — wrap `<App/>` in `<DialogProvider>`.
- `web/src/components/Rail.tsx` — single Projects icon + hover flyout.
- `web/src/components/SessionMenuBar.tsx` — dialogs + "Move to feature…".
- `web/src/components/SessionTree.tsx` — status rank/color (+ `working`), empty CTA.
- `web/src/pages/VaultPage.tsx` — render md/html/image/text-code; raw-mode iframe.
- `web/src/panels/TabbedPanel.tsx` — register Notes + Files components.
- `web/src/types.ts` — `SessionStatus += 'working'`, `GlobalViewKey += 'projects'`.
- `web/src/pages/OpsPage.tsx` — friendlier empty state.
- `lib/vault/files-router.js` — `?raw=1` Buffer + Content-Type.
- `server.js` — status naming re-key, idle-sweep, `lastActivity`, rollup fix, session-files routes.
- `hooks/stop.sh` — status `active`; new `hooks/user-prompt-submit.sh`.
- Existing specs to reconcile: `test/e2e/shell-layout.spec.js`, `test/e2e/home-inbox.spec.js`, `test/e2e/ops-ui.spec.js`.

---

# Phase A — Modal / dialog system (issue 5)

### Task A1: Modal primitive + DialogProvider + useDialog

**Files:**
- Create: `web/src/components/Modal.tsx`
- Create: `web/src/components/DialogProvider.tsx`
- Create: `web/src/hooks/useDialog.ts`
- Modify: `web/src/main.tsx`

- [ ] **Step 1: Create the Modal primitive** — `web/src/components/Modal.tsx`

```tsx
// A Phosphor-themed modal: centered card, opaque backdrop, focus-trapped, Esc/
// backdrop cancel. No filled buttons. Rendered by DialogProvider, not used directly.
import { useEffect, useRef } from 'react';

interface ModalProps {
  title?: string;
  onCancel: () => void;
  children: React.ReactNode;
  testid?: string;
}

export default function Modal({ title, onCancel, children, testid = 'modal' }: ModalProps) {
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onCancel(); } };
    document.addEventListener('keydown', onKey, true);
    // Focus the first focusable control in the card.
    requestAnimationFrame(() => {
      cardRef.current?.querySelector<HTMLElement>('input,button,textarea,select')?.focus();
    });
    return () => document.removeEventListener('keydown', onKey, true);
  }, [onCancel]);

  return (
    <div
      data-testid={`${testid}-backdrop`}
      className="fixed inset-0 z-50 grid place-items-center bg-bg-0/70 backdrop-blur-[1px]"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}
    >
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-label={title || 'Dialog'}
        data-testid={testid}
        className="min-w-[320px] max-w-[480px] rounded-sm border border-border-2 bg-bg-1 shadow-xl font-mono"
        onMouseDown={(e) => e.stopPropagation()}
      >
        {title && (
          <div className="px-4 py-2 border-b border-border-1 text-text-1 text-sm">{title}</div>
        )}
        <div className="px-4 py-3 text-text-2 text-sm">{children}</div>
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Create the DialogProvider** — `web/src/components/DialogProvider.tsx`

```tsx
// Imperative dialog API mounted once at the app root. useDialog() returns
// promise-based alert/confirm/prompt/pick that replace window.alert/confirm/prompt.
import { createContext, useCallback, useMemo, useState } from 'react';
import Modal from './Modal';

export interface PickOption { value: string; label: string }
export interface DialogApi {
  alert(message: string, opts?: { title?: string }): Promise<void>;
  confirm(message: string, opts?: { title?: string; danger?: boolean; okLabel?: string }): Promise<boolean>;
  prompt(label: string, opts?: { title?: string; default?: string; placeholder?: string }): Promise<string | null>;
  pick(opts: { title?: string; options: PickOption[]; allowCreate?: boolean }): Promise<string | null>;
}

// eslint-disable-next-line react-refresh/only-export-components
export const DialogContext = createContext<DialogApi | null>(null);

type Req =
  | { kind: 'alert'; message: string; title?: string; resolve: (v: void) => void }
  | { kind: 'confirm'; message: string; title?: string; danger?: boolean; okLabel?: string; resolve: (v: boolean) => void }
  | { kind: 'prompt'; label: string; title?: string; def?: string; placeholder?: string; resolve: (v: string | null) => void }
  | { kind: 'pick'; title?: string; options: PickOption[]; allowCreate?: boolean; resolve: (v: string | null) => void };

const btn = 'px-3 py-1 rounded-sm border font-mono text-xs transition-colors ';
const btnPlain = btn + 'border-border-2 text-text-2 hover:border-accent hover:text-text-1';
const btnPrimary = btn + 'border-accent text-accent hover:bg-bg-2';
const btnDanger = btn + 'border-border-2 text-text-2 hover:border-err hover:text-err';

export default function DialogProvider({ children }: { children: React.ReactNode }) {
  const [req, setReq] = useState<Req | null>(null);
  const [field, setField] = useState('');

  const close = useCallback(() => setReq(null), []);

  const api = useMemo<DialogApi>(() => ({
    alert: (message, opts) => new Promise((resolve) => setReq({ kind: 'alert', message, title: opts?.title, resolve })),
    confirm: (message, opts) => new Promise((resolve) =>
      setReq({ kind: 'confirm', message, title: opts?.title, danger: opts?.danger, okLabel: opts?.okLabel, resolve })),
    prompt: (label, opts) => { setField(opts?.default ?? ''); return new Promise((resolve) =>
      setReq({ kind: 'prompt', label, title: opts?.title, def: opts?.default, placeholder: opts?.placeholder, resolve })); },
    pick: (opts) => { setField(''); return new Promise((resolve) =>
      setReq({ kind: 'pick', title: opts.title, options: opts.options, allowCreate: opts.allowCreate, resolve })); },
  }), []);

  const settle = (value: unknown) => { const r = req; close(); if (r) (r.resolve as (v: unknown) => void)(value); };

  return (
    <DialogContext.Provider value={api}>
      {children}
      {req && (
        <Modal title={req.title ?? defaultTitle(req)} onCancel={() => settle(cancelValue(req))} testid="dialog">
          {req.kind === 'alert' && (
            <>
              <p className="whitespace-pre-wrap" data-testid="dialog-message">{req.message}</p>
              <div className="mt-4 flex justify-end gap-2">
                <button type="button" className={btnPrimary} data-testid="dialog-ok" onClick={() => settle(undefined)}>OK</button>
              </div>
            </>
          )}
          {req.kind === 'confirm' && (
            <>
              <p className="whitespace-pre-wrap" data-testid="dialog-message">{req.message}</p>
              <div className="mt-4 flex justify-end gap-2">
                <button type="button" className={btnPlain} data-testid="dialog-cancel" onClick={() => settle(false)}>Cancel</button>
                <button type="button" className={req.danger ? btnDanger : btnPrimary} data-testid="dialog-ok" onClick={() => settle(true)}>
                  {req.okLabel ?? 'OK'}
                </button>
              </div>
            </>
          )}
          {req.kind === 'prompt' && (
            <form onSubmit={(e) => { e.preventDefault(); settle(field.trim() || null); }}>
              <label className="block text-text-2 mb-1">{req.label}</label>
              <input
                autoFocus value={field} placeholder={req.placeholder}
                onChange={(e) => setField(e.target.value)} data-testid="dialog-input"
                className="w-full bg-bg-0 text-text-1 px-2 py-1 rounded-sm border border-border-2 focus:border-accent outline-none"
              />
              <div className="mt-4 flex justify-end gap-2">
                <button type="button" className={btnPlain} data-testid="dialog-cancel" onClick={() => settle(null)}>Cancel</button>
                <button type="submit" className={btnPrimary} data-testid="dialog-ok">OK</button>
              </div>
            </form>
          )}
          {req.kind === 'pick' && (
            <>
              <div className="max-h-60 overflow-auto flex flex-col gap-1" data-testid="dialog-options">
                {req.options.map((o) => (
                  <button key={o.value} type="button" data-testid={`dialog-option-${o.value}`}
                    className="text-left px-2 py-1 rounded-sm border border-border-2 text-text-1 hover:border-accent transition-colors"
                    onClick={() => settle(o.value)}>{o.label}</button>
                ))}
              </div>
              {req.allowCreate && (
                <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (field.trim()) settle(field.trim()); }}>
                  <input value={field} onChange={(e) => setField(e.target.value)} placeholder="New…" data-testid="dialog-create-input"
                    className="flex-1 bg-bg-0 text-text-1 px-2 py-1 rounded-sm border border-border-2 focus:border-accent outline-none" />
                  <button type="submit" className={btnPrimary} data-testid="dialog-create">Create</button>
                </form>
              )}
              <div className="mt-3 flex justify-end">
                <button type="button" className={btnPlain} data-testid="dialog-cancel" onClick={() => settle(null)}>Cancel</button>
              </div>
            </>
          )}
        </Modal>
      )}
    </DialogContext.Provider>
  );
}

function defaultTitle(r: Req): string {
  return { alert: 'Notice', confirm: 'Confirm', prompt: 'Input', pick: 'Choose' }[r.kind];
}
function cancelValue(r: Req): unknown {
  return r.kind === 'confirm' ? false : r.kind === 'alert' ? undefined : null;
}
```

- [ ] **Step 3: Create the hook** — `web/src/hooks/useDialog.ts`

```ts
import { useContext } from 'react';
import { DialogContext, type DialogApi } from '../components/DialogProvider';

export function useDialog(): DialogApi {
  const ctx = useContext(DialogContext);
  if (!ctx) throw new Error('useDialog must be used within <DialogProvider>');
  return ctx;
}
```

- [ ] **Step 4: Wrap the app** — `web/src/main.tsx`, replace the render line:

```tsx
import { createRoot } from 'react-dom/client';
import App from './App';
import DialogProvider from './components/DialogProvider';
import './styles/index.css';

createRoot(document.getElementById('root')!).render(
  <DialogProvider><App /></DialogProvider>,
);
```

- [ ] **Step 5: Build to verify it compiles**

Run: `npm run build`
Expected: Vite build succeeds, no TS errors.

- [ ] **Step 6: Commit**

```bash
git add web/src/components/Modal.tsx web/src/components/DialogProvider.tsx web/src/hooks/useDialog.ts web/src/main.tsx
git commit -m "feat(ui): Phosphor modal + DialogProvider (alert/confirm/prompt/pick)"
```

### Task A2: Replace all native dialogs

**Files:**
- Modify: `web/src/App.tsx`, `web/src/components/SessionMenuBar.tsx`, `web/src/pages/VaultPage.tsx`
- Test: `test/e2e/dialogs.spec.js`

- [ ] **Step 1: App.tsx** — add `const dialog = useDialog();` at the top of `App()` (import `useDialog`). Replace the 5 native calls:
  - `addFeature`: `const name = await dialog.prompt('New feature name:', { title: 'New feature' }); if (!name) return;`
  - `addProject`: `const dir = await dialog.prompt('Project absolute path:', { title: 'Add project' }); if (!dir) return;`
  - The 3 `window.alert(...)` in `spawnSession`/`addFeature`/`addProject` → `await dialog.alert(...)` (keep the same message strings, add `{ title: 'Error' }`). These handlers become `async` (they already are).

- [ ] **Step 2: SessionMenuBar.tsx** — `useDialog()` can't be called inside the class-free component's `action()` directly across the prompt; add `const dialog = useDialog();` at component top. Replace:
  - add-dir prompt → `const dir = await dialog.prompt('Add a directory to this session:', { title: 'Add dir' });`
  - reveal alert → `await dialog.alert(\`vault scope:\nprojects/${session.project}/features/${session.feature}/sessions/${session.id}\`, { title: 'Reveal vault' });`
  - catch alert → `await dialog.alert(\`Action failed: ${...}\`, { title: 'Error' });`

- [ ] **Step 3: VaultPage.tsx** — `useDialog()` at top; replace the delete confirm:
  `if (!(await dialog.confirm(\`Delete ${selected}?\`, { title: 'Delete note', danger: true, okLabel: 'Delete' }))) return;`

- [ ] **Step 4: Verify no native dialogs remain**

Run: `grep -rn "window.alert\|window.confirm\|window.prompt" web/src`
Expected: no output.

- [ ] **Step 5: Write the e2e spec** — `test/e2e/dialogs.spec.js`

```js
// Phase A: native dialogs replaced by the Phosphor DialogProvider.
const { test, expect } = require('@playwright/test');
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');
const CWD = process.cwd();

test.beforeAll(() => { execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' }); });

async function newSession(baseURL) {
  const res = await fetch(`${baseURL}/api/sessions`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: CWD, cmd: 'cat' }),
  });
  return res.json();
}

test('add-feature uses the modal prompt, not window.prompt', async ({ page }) => {
  const srv = await startServer();
  try {
    await newSession(srv.baseURL);
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="session-tree"]');
    await page.locator('[data-testid="tree-add-feature"]').click();
    await expect(page.locator('[data-testid="dialog"]')).toBeVisible();
    await page.locator('[data-testid="dialog-input"]').fill('Billing');
    await page.locator('[data-testid="dialog-ok"]').click();
    await expect(page.locator('[data-testid="session-tree"]')).toContainText('Billing');
  } finally { await srv.stop(); }
});

test('Esc cancels the modal', async ({ page }) => {
  const srv = await startServer();
  try {
    await newSession(srv.baseURL);
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="session-tree"]');
    await page.locator('[data-testid="tree-add-feature"]').click();
    await expect(page.locator('[data-testid="dialog"]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-testid="dialog"]')).toHaveCount(0);
  } finally { await srv.stop(); }
});
```

- [ ] **Step 6: Run the spec**

Run: `npx playwright test test/e2e/dialogs.spec.js`
Expected: 2 passed.

- [ ] **Step 7: Commit**

```bash
git add web/src/App.tsx web/src/components/SessionMenuBar.tsx web/src/pages/VaultPage.tsx test/e2e/dialogs.spec.js
git commit -m "feat(ui): replace all native dialogs with DialogProvider"
```

---

# Phase B — Shell layout restructure (issues 1, 2, 3)

### Task B1: Opaque full-width global overlay

**Files:**
- Modify: `web/src/App.tsx`
- Test: extend `test/e2e/shell-layout.spec.js`

- [ ] **Step 1: Wrap the project layout + lift the overlay.** In `App.tsx`'s returned JSX, restructure so the Rail is followed by ONE `relative` main-area that contains the tree, splitters, terminal column, and panel (all unchanged, still mounted), and the global views render as a sibling **opaque full-area overlay**. Replace the current structure (Rail + tree + splitter + center column [with overlays inside] + splitter + panel) with:

```tsx
return (
  <div className="h-full w-full flex overflow-hidden bg-bg-0" data-testid="app-shell">
    <Rail /* …same props… */ />

    {/* main-area: the whole project layout stays mounted; global views overlay it. */}
    <div className="flex-1 min-w-0 h-full relative" data-testid="main-area">
      {/* project layout */}
      <div className="absolute inset-0 flex">
        <div style={{ width: treeW }} className="shrink-0 h-full">
          <SessionTree /* …same props… */ />
        </div>
        <Splitter onResize={onTreeResize} ariaLabel="Resize session tree" />
        <div className="flex-1 min-w-0 h-full flex flex-col">
          <SessionMenuBar /* …same props… */ />
          <div className="flex-1 min-h-0 relative">
            <Terminals sessions={sessions} activeId={activeId}
              onNewSession={() => { if (activeProject) spawnSession(activeProject); }} />
            {treeSessions.length === 0 && activeProject && (
              <Empty label="# no session" hint={`No sessions in ${activeProject.name} yet.`}
                actionLabel="+ new session" onAction={() => spawnSession(activeProject)} />
            )}
          </div>
        </div>
        <Splitter onResize={onPanelResize} ariaLabel="Resize panel" />
        <div style={{ width: panelCollapsed ? 36 : panelW }} className="shrink-0 h-full">
          <TabbedPanel session={activeSession} collapsed={panelCollapsed}
            onToggleCollapse={() => setPanelCollapsed((v) => !v)} />
        </div>
      </div>

      {/* OPAQUE full-area global overlay (rail→edge). bg-bg-0 on EVERY view. */}
      {showGlobalView && (
        <div className="absolute inset-0 z-20 bg-bg-0" data-testid={`global-${view.key}`}>
          {renderGlobalView()}
        </div>
      )}

      <Disconnected />
    </div>

    <CommandPalette /* …same props… */ />
  </div>
);
```

  Extract the per-key body into a local `renderGlobalView()` that returns the existing `VaultPage` / `OpsPage` / `HomePage` / `GraphPage` / `InboxPage` / fallback bodies (move the JSX from the current inline blocks; keep their inner `data-testid`s like `vault-page`, but the outer opaque wrapper now owns `global-<key>`). Remove the now-duplicate `data-testid="global-home"` etc. from inner wrappers to avoid duplicates.

- [ ] **Step 2: Remove the old in-column overlay blocks** (the `{showGlobalView && view.key === 'vault' …}` … `inbox` … fallback blocks that lived inside the center column) — they're now consolidated into `renderGlobalView()`.

- [ ] **Step 3: Build**

Run: `npm run build`
Expected: success.

- [ ] **Step 4: Reconcile existing specs.** Some specs assume the terminal is visible *behind* a global view. Run the affected specs and update assertions to expect the terminal hidden behind the opaque overlay:

Run: `npx playwright test test/e2e/home-inbox.spec.js test/e2e/ops-ui.spec.js test/e2e/shell-layout.spec.js`
Expected: any failure is an assertion that the terminal shows behind `global-*`; change it to assert `[data-testid="terminals"]` is **not** visible / the overlay `bg-bg-0` covers it. Keep assertions that the global page content renders.

- [ ] **Step 5: Add a coverage test** to `shell-layout.spec.js`:

```js
test('global views are opaque full-width; tree + panel are hidden behind', async ({ page }) => {
  const srv = await startServer();
  try {
    await fetch(`${srv.baseURL}/api/sessions`, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: process.cwd(), cmd: 'cat' }) });
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="session-tree"]');
    await page.locator('[data-testid="rail-global-home"]').click();
    const overlay = page.locator('[data-testid="global-home"]');
    await expect(overlay).toBeVisible();
    // Opaque: solid bg, covers the full main area (no terminal painted through).
    await expect(overlay).toHaveCSS('background-color', 'rgb(10, 14, 12)'); // --bg-0
    const box = await overlay.boundingBox();
    const main = await page.locator('[data-testid="main-area"]').boundingBox();
    expect(Math.round(box.width)).toBe(Math.round(main.width));
  } finally { await srv.stop(); }
});

// GUARDRAIL for the entire phase: the project layout must stay MOUNTED behind the
// overlay. If the executor makes it conditional ({!showGlobalView && <layout>}),
// switching through a global view unmounts <Terminals> → re-attach → double
// scrollback. Round-trip through Home and assert exactly ONE attach for the id.
test('switching through a global view does NOT re-attach the terminal', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await (await fetch(`${srv.baseURL}/api/sessions`, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: process.cwd(), cmd: 'cat' }) })).json();
    await page.goto(srv.baseURL);
    await page.waitForSelector(`[data-testid="terminal-${s.id}"]`);
    await page.waitForTimeout(200); // let the initial attach land
    const attachesFor = async () => page.evaluate((id) =>
      (window.__fleetSent || []).filter((m) => m === 'attach' || (typeof m === 'object' && m.type === 'attach' && m.sessionId === id)).length, s.id);
    const before = await attachesFor();
    await page.locator('[data-testid="rail-global-home"]').click();
    await expect(page.locator('[data-testid="global-home"]')).toBeVisible();
    await page.locator('[data-testid="rail-global-vault"]').click();
    await page.locator('[data-testid="rail-global-home"]').click();
    // Return to the project view (activate the session via the command palette or tree).
    await page.locator('[data-testid="rail-projects"]').click();
    await page.locator(`[data-testid="project-open-${process.cwd()}"]`).click();
    await page.waitForTimeout(200);
    const after = await attachesFor();
    expect(after).toBe(before); // no new attach — terminal never unmounted
  } finally { await srv.stop(); }
});
```

  NOTE: `__fleetSent` records raw client sends; confirm its element shape in `useFleetSocket.ts` and adjust the filter (it may store the JSON string or the typed object). If Phase C's `rail-projects`/`project-open-*` aren't built yet, return to the project view by clicking a `tree-session-*` row instead, then re-tighten this test in Phase C.

- [ ] **Step 6: Commit**

```bash
git add web/src/App.tsx test/e2e/shell-layout.spec.js test/e2e/home-inbox.spec.js test/e2e/ops-ui.spec.js
git commit -m "fix(ui): global views are opaque + full-width; hide tree/panel/terminal behind them (issues 1,2,3)"
```

### Task B2: Re-fit terminal on splitter drag

**Files:**
- Modify: `web/src/App.tsx`

- [ ] **Step 1: Add a debounced resize broadcast.** The `<Terminal>` already re-fits on `window` `resize` while active (Terminal.tsx:88-92). After a splitter drag changes a column width, dispatch a `resize` event so the active terminal re-fits. In `App.tsx`, add near the other helpers:

```tsx
// After a splitter drag changes a column width, nudge the active terminal to
// re-fit. <Terminal> listens to window 'resize' (only the active one acts).
const nudgeRef = useRef<number | null>(null);
const nudgeTerminalFit = useCallback(() => {
  if (nudgeRef.current) cancelAnimationFrame(nudgeRef.current);
  nudgeRef.current = requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
}, []);
```

  Then call `nudgeTerminalFit();` at the end of both `onTreeResize` and `onPanelResize` (after `persist`/`clamp`). Import `useRef` if not already imported.

- [ ] **Step 2: Build + run the splitter spec**

Run: `npm run build && npx playwright test test/e2e/shell-layout.spec.js -g "splitter"`
Expected: PASS (the existing splitter-persist test still passes; no overflow regression).

- [ ] **Step 3: Commit**

```bash
git add web/src/App.tsx
git commit -m "fix(ui): re-fit active terminal on splitter drag (issue 3b)"
```

---

# Phase C — Projects navigation (issue 4)

### Task C1: Add the `projects` global view + types

**Files:**
- Modify: `web/src/types.ts`

- [ ] **Step 1:** In `types.ts`, change:

```ts
export type GlobalViewKey = 'home' | 'memory' | 'vault' | 'ops' | 'inbox' | 'projects';
```

- [ ] **Step 2: Commit**

```bash
git add web/src/types.ts
git commit -m "chore(types): add 'projects' global view key"
```

### Task C2: ProjectsPage grid

**Files:**
- Create: `web/src/pages/ProjectsPage.tsx`
- Modify: `web/src/App.tsx`

- [ ] **Step 1: Create the grid page** — `web/src/pages/ProjectsPage.tsx`

```tsx
// The full-page Projects grid (global view 'projects'): a card per project with
// session count + a status rollup, "Open" and "+ new session" actions.
import type { ProjectSummary, SessionSummary } from '../types';

const STATUS_RANK: Record<string, number> = { 'needs-you': 4, working: 3, active: 2, idle: 1, exited: 0 };
const STATUS_COLOR: Record<string, string> = {
  'needs-you': 'var(--warn)', working: 'var(--warn)', active: 'var(--ok)', idle: 'var(--text-3)', exited: 'var(--err)',
};
function rollup(ss: SessionSummary[]): string {
  let best = 'idle', rank = -1;
  for (const s of ss) { const r = STATUS_RANK[s.status] ?? -1; if (r > rank) { rank = r; best = s.status; } }
  return ss.length ? best : 'idle';
}

interface Props {
  projects: ProjectSummary[];
  sessions: SessionSummary[];
  onOpen: (p: ProjectSummary) => void;
  onNewSession: (p: ProjectSummary) => void;
}

export default function ProjectsPage({ projects, sessions, onOpen, onNewSession }: Props) {
  return (
    <div className="h-full w-full overflow-auto bg-bg-0 p-6 font-mono" data-testid="projects-page">
      <h1 className="text-text-1 text-sm mb-4"># projects</h1>
      {projects.length === 0 && <div className="text-text-3 text-xs">no projects yet — use + on the rail to add one.</div>}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3">
        {projects.map((p) => {
          const ss = sessions.filter((s) => s.projectPath === p.path);
          const status = rollup(ss);
          return (
            <div key={p.path} data-testid={`project-card-${p.path}`}
              className="rounded-sm border border-border-2 bg-bg-1 p-3 flex flex-col gap-2 hover:border-accent transition-colors">
              <div className="flex items-center gap-2">
                <span className="inline-block w-2 h-2 rounded-full shrink-0" style={{ background: STATUS_COLOR[status] }} />
                <span className="text-text-1 text-sm truncate" title={p.path}>{p.name}</span>
              </div>
              <div className="text-text-3 text-[11px] truncate" title={p.path}>{p.path}</div>
              <div className="text-text-2 text-[11px]">{ss.length} session{ss.length === 1 ? '' : 's'}</div>
              <div className="mt-1 flex gap-2">
                <button type="button" data-testid={`project-open-${p.path}`} onClick={() => onOpen(p)}
                  className="px-2 py-1 rounded-sm border border-border-2 text-text-1 text-xs hover:border-accent transition-colors">Open</button>
                <button type="button" data-testid={`project-new-${p.path}`} onClick={() => onNewSession(p)}
                  className="px-2 py-1 rounded-sm border border-border-2 text-text-2 text-xs hover:border-accent transition-colors">+ new session</button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Route it in App.tsx.** Import `ProjectsPage`. In `renderGlobalView()` (from Task B1) add a `projects` branch returning:

```tsx
<ProjectsPage projects={projects} sessions={sessions}
  onOpen={(p) => openProjectInTree(p)}
  onNewSession={(p) => spawnSession(p)} />
```

  `openProjectInTree` already sets the view to `{ kind: 'project', path }` (App.tsx) — so "Open" leaves the global overlay and shows that project.

- [ ] **Step 3: Build**

Run: `npm run build`
Expected: success.

- [ ] **Step 4: Commit**

```bash
git add web/src/pages/ProjectsPage.tsx web/src/App.tsx
git commit -m "feat(ui): Projects grid page (global view)"
```

### Task C3: Rail — single Projects icon + hover flyout

**Files:**
- Modify: `web/src/components/Rail.tsx`, `web/src/App.tsx`
- Test: `test/e2e/projects-nav.spec.js`

- [ ] **Step 1: Rail.tsx** — replace the `{/* project circles, overflow-scroll */}` block with a single **Projects icon** that (a) opens the grid on click and (b) reveals a hover **flyout** of project circles. Add an `onOpenProjects` prop to `RailProps`. The circles keep their existing `data-testid="rail-project-<path>"` so other code/tests still target them.

```tsx
{/* Projects: one icon; hover reveals a flyout rail of all project circles;
    click opens the full-page grid. */}
<div className="relative group flex flex-col items-center" data-testid="rail-projects-wrap">
  <button
    type="button"
    onClick={onOpenProjects}
    title="Projects"
    aria-label="Projects"
    data-testid="rail-projects"
    className={railBtn(view.kind === 'global' && view.key === 'projects' ? '!border-accent text-accent' : 'text-text-2 text-base')}
  >
    ▢
  </button>
  {/* flyout (hover) */}
  <div
    data-testid="rail-projects-flyout"
    className="invisible opacity-0 group-hover:visible group-hover:opacity-100 transition-opacity
               absolute left-full top-0 ml-1 z-40 max-h-[60vh] overflow-y-auto
               flex flex-col items-center gap-1.5 p-1.5 rounded-sm border border-border-2 bg-bg-1 shadow-xl"
  >
    {projects.length === 0 && <span className="text-text-3 text-[10px] px-2 py-1 whitespace-nowrap">no projects</span>}
    {projects.map((p) => {
      const isActive = view.kind === 'project' && activeProjectPath === p.path;
      return (
        <button key={p.path} type="button" onClick={() => onSelectProject(p)}
          title={`${p.name}\n${p.path}`} aria-label={`Project ${p.name}`}
          data-testid={`rail-project-${p.path}`}
          className={'grid place-items-center w-9 h-9 rounded-sm border text-[11px] font-mono transition-colors ' +
            (isActive ? 'border-accent text-text-1' : 'border-border-2 text-text-2 hover:border-accent')}
          style={{ background: circleColor(p.name) }}>
          {initials(p.name)}
        </button>
      );
    })}
  </div>
</div>
```

  Keep `circleColor`/`initials` (still used). Remove the old `linkedPaths` dot rendering only if it was inside the removed block — preserve the `linkedPaths` prop signature to avoid breaking callers (it's currently passed `new Set()`).

- [ ] **Step 2: App.tsx** — pass `onOpenProjects={() => setView({ kind: 'global', key: 'projects' })}` to `<Rail>`.

- [ ] **Step 3: Write the e2e spec** — `test/e2e/projects-nav.spec.js`

```js
const { test, expect } = require('@playwright/test');
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');
const CWD = process.cwd();
test.beforeAll(() => { execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' }); });

test('Projects icon: hover flyout lists projects; click opens the grid', async ({ page }) => {
  const srv = await startServer();
  try {
    await fetch(`${srv.baseURL}/api/sessions`, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: CWD, cmd: 'cat' }) });
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="rail-projects"]');
    // hover -> flyout reveals a project circle
    await page.locator('[data-testid="rail-projects-wrap"]').hover();
    await expect(page.locator(`[data-testid="rail-project-${CWD}"]`)).toBeVisible();
    // click the icon -> the grid page
    await page.locator('[data-testid="rail-projects"]').click();
    await expect(page.locator('[data-testid="projects-page"]')).toBeVisible();
    await expect(page.locator(`[data-testid="project-card-${CWD}"]`)).toBeVisible();
    // Open -> leaves the grid for that project's tree
    await page.locator(`[data-testid="project-open-${CWD}"]`).click();
    await expect(page.locator('[data-testid="projects-page"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="session-tree"]')).toBeVisible();
  } finally { await srv.stop(); }
});
```

- [ ] **Step 4: Reconcile EVERY spec that touches a project circle.** The flyout circles are `invisible opacity-0` until hover, and Playwright will not click an invisible element. Grep all specs and fix each hit to hover `rail-projects-wrap` first (or use the grid page):

Run: `grep -rn "rail-project-" test/e2e`
Expected: a list (likely `shell-layout`, `mvp-contract`, `projects`, and any command-palette/project-open flow). For each, insert `await page.locator('[data-testid="rail-projects-wrap"]').hover();` before the circle is clicked/asserted-visible. Keep the global-icons + add-project + settings assertions in shell-layout test 1.

- [ ] **Step 5: Run**

Run: `npx playwright test test/e2e/projects-nav.spec.js test/e2e/shell-layout.spec.js`
Expected: all pass.

- [ ] **Step 6: Commit**

```bash
git add web/src/components/Rail.tsx web/src/App.tsx test/e2e/projects-nav.spec.js test/e2e/shell-layout.spec.js
git commit -m "feat(ui): single Projects rail icon with hover flyout + grid (issue 4)"
```

---

# Phase D — Status model + "working" state (issue 10)

### Task D1: Add `working` to the type + tree rank/color

**Files:**
- Modify: `web/src/types.ts`, `web/src/components/SessionTree.tsx`

- [ ] **Step 1: types.ts** —
```ts
export type SessionStatus = 'working' | 'active' | 'idle' | 'needs-you' | 'exited';
```

- [ ] **Step 2: SessionTree.tsx** — update the rank/color maps (lines 10-16) to:
```ts
const STATUS_RANK: Record<string, number> = { 'needs-you': 4, working: 3, active: 2, idle: 1, exited: 0 };
const STATUS_COLOR: Record<string, string> = {
  'needs-you': 'var(--warn)',
  working: 'var(--warn)',   // amber; pulsing via the dot class below
  active: 'var(--ok)',
  idle: 'var(--text-3)',
  exited: 'var(--err)',
};
```
  And make the `working` dot pulse: in `StatusDot`, add `className={'inline-block w-2 h-2 rounded-full shrink-0' + (status === 'working' ? ' animate-pulse' : '')}`.

- [ ] **Step 3: Build**

Run: `npm run build`
Expected: success (TS now knows `working`).

- [ ] **Step 4: Commit**

```bash
git add web/src/types.ts web/src/components/SessionTree.tsx
git commit -m "feat(ui): add 'working' status (amber, pulsing) to the tree"
```

### Task D2: Server — re-key auto-naming, idle-sweep, lastActivity, rollup fix

**Files:**
- Modify: `server.js`

- [ ] **Step 1: Re-key auto-naming** (server.js:780). Change the trigger from `status === 'idle'` to the first Stop signal, independent of the resulting status:

```js
// First Stop runs the auto-naming heuristic ONCE, never over a manual name.
if (source === 'stop' && session.meta.name_source !== 'manual' && !session._autoNamed) {
  session._autoNamed = true;
  const label = nameFromTranscript(session.transcriptId);
  if (label) {
    session.meta.name = label; session.meta.name_source = 'auto'; session.label = label;
    broadcast(session, { type: 'renamed', sessionId: session.id, name: label, name_source: 'auto' });
  }
}
```
  Add `const { status, source } = req.body || {};` at the top of the handler (it currently destructures only `status`).

- [ ] **Step 2: Stamp `lastActivity`.** Where the PTY's `onData`/data handler writes to the session buffer, set `session.lastActivity = Date.now();`. Also set it on WS `input` for that session, and initialize `lastActivity` at session creation (next to `status: 'active'`). (Find the `pty.onData`/`data` handler near `summarize`/buffer append in `server.js` and add the stamp.)

- [ ] **Step 3: Idle-sweep.** After the registry/`broadcast` are defined, add a single interval that demotes ready-but-stale `active` sessions to `idle` (backgrounded):

```js
// Backgrounded sweep: an 'active' (ready) session with no PTY activity for
// FLEET_IDLE_MS becomes 'idle'. working/needs-you/exited are never demoted.
const IDLE_MS = Number(process.env.FLEET_IDLE_MS || 5 * 60 * 1000);
setInterval(() => {
  const now = Date.now();
  for (const s of sessions.values()) {
    if (s.status === 'active' && s.lastActivity && now - s.lastActivity > IDLE_MS) {
      s.status = 'idle'; s.meta.status = 'idle';
      broadcast(s, { type: 'status', sessionId: s.id, status: 'idle' });
    }
  }
}, 30_000).unref();
```

- [ ] **Step 4: Rollup fix** (server.js:334). The "all idle" check references a stale `'running'`. Update to the real vocabulary:
```js
const noneRunning = [...sessions.values()].every((s) => s.status !== 'active' && s.status !== 'working');
```

- [ ] **Step 4b: Inbox vocab check.** The `/api/inbox` handler (server.js:740) builds the needs-you count. Confirm it keys on `status === 'needs-you'` (not a status allow/deny-list that a new `working` value would wrongly fall into). If it branches on any status string, ensure `working` is classified as "not an inbox item" (working sessions are busy, not waiting). Run `grep -n "status" server.js | sed -n '/inbox/,+20p'` or read lines 740-772 and reconcile.

- [ ] **Step 5: Reactivate on input.** In the WS `input` handler (where `lastActivity` is stamped in Step 2), if `session.status === 'idle'` flip it back to `active` and broadcast a `status`:
```js
if (session.status === 'idle') {
  session.status = 'active'; session.meta.status = 'active';
  broadcast(session, { type: 'status', sessionId: session.id, status: 'active' });
}
```

- [ ] **Step 6: Run the existing hooks/server specs** to confirm no regression:

Run: `npx playwright test test/e2e/hooks.spec.js test/e2e/server-foundation.spec.js`
Expected: pass. (If `hooks.spec.js` asserts Stop→idle, update it to Stop→active in Task D4.)

- [ ] **Step 7: Commit**

```bash
git add server.js
git commit -m "feat(server): working/active/idle model — naming re-key, idle-sweep, lastActivity, rollup fix"
```

### Task D3: Hooks — Stop→active, new UserPromptSubmit→working

**Files:**
- Modify: `hooks/stop.sh`
- Create: `hooks/user-prompt-submit.sh`
- Modify: the project's Claude settings that registers hooks (same place `session-start`/`stop`/`notification` are registered — check `.claude/settings.json` / `.claude/settings.local.json` in this repo).

- [ ] **Step 1: hooks/stop.sh** — change the posted status from `idle` to `active` (keep `source:"stop"` so naming still triggers):
```bash
curl -s -XPOST "$FLEET_NOTIFY_URL/api/sessions/$FLEET_SESSION/status" \
  -H 'content-type: application/json' \
  -d '{"status":"active","source":"stop"}' >/dev/null 2>&1 || true
```

- [ ] **Step 2: Create hooks/user-prompt-submit.sh** (mirror stop.sh's guards; mark working):
```bash
#!/usr/bin/env bash
# UserPromptSubmit hook: the user submitted a prompt → Claude is working.
set -euo pipefail
[ -n "${FLEET_NOTIFY_URL:-}" ] || exit 0
[ -n "${FLEET_SESSION:-}" ] || exit 0
curl -s -XPOST "$FLEET_NOTIFY_URL/api/sessions/$FLEET_SESSION/status" \
  -H 'content-type: application/json' \
  -d '{"status":"working","source":"user-prompt-submit"}' >/dev/null 2>&1 || true
```
  Then `chmod +x hooks/user-prompt-submit.sh`.

- [ ] **Step 3: Register the hook (verified mechanism).** The server passes `--settings <repo>/.claude/settings.json` to every spawned Claude (server.js:159-164), so hooks added there reach all sessions. Add a `UserPromptSubmit` block to `.claude/settings.json` alongside the existing `SessionStart`/`Stop`/`Notification`/`PostToolUse` blocks, using the **absolute** path format the others use:

```json
"UserPromptSubmit": [
  {
    "matcher": "",
    "hooks": [
      { "type": "command", "command": "/home/adhi/Projects/Personal/claude-over-web/hooks/user-prompt-submit.sh", "timeout": 15 }
    ]
  }
]
```

  ⚠️ **The e2e in D4 drives `/api/sessions/:id/status` directly — it does NOT exercise the hook firing.** So this registration is the *only* thing that makes `working` appear in the real app, and no automated test guards it. After wiring, do a manual smoke (D4 Step 4) confirming a real prompt flips the dot to amber.

- [ ] **Step 4: Commit**

```bash
git add hooks/stop.sh hooks/user-prompt-submit.sh .claude/
git commit -m "feat(hooks): Stop→active, UserPromptSubmit→working"
```

### Task D4: Status e2e

**Files:**
- Test: `test/e2e/status-working.spec.js`; update `test/e2e/hooks.spec.js` if it asserted Stop→idle.

- [ ] **Step 1: Write `test/e2e/status-working.spec.js`** (drives the status bus directly — no live Claude):

```js
const { test, expect } = require('@playwright/test');
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');
const CWD = process.cwd();
test.beforeAll(() => { execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' }); });

async function newSession(baseURL) {
  const r = await fetch(`${baseURL}/api/sessions`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: CWD, cmd: 'cat' }) });
  return r.json();
}
async function postStatus(baseURL, id, body) {
  return fetch(`${baseURL}/api/sessions/${id}/status`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

// NOTE: this drives the status bus directly — it verifies the SERVER + UI mapping,
// not the hook trigger. The naming re-key (D2 Step 1) is guarded by hooks.spec.js
// (see Step 1b), not here (a cat session's transcript yields no name).
test('working → amber pulsing dot; active → green', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    await page.goto(srv.baseURL);
    await page.waitForSelector(`[data-testid="session-dot-${s.id}"]`);
    const dot = page.locator(`[data-testid="session-dot-${s.id}"]`);

    await postStatus(srv.baseURL, s.id, { status: 'working', source: 'user-prompt-submit' });
    await expect(dot).toHaveAttribute('data-status', 'working');
    await expect(dot).toHaveCSS('background-color', 'rgb(217, 180, 91)'); // --warn #d9b45b

    await postStatus(srv.baseURL, s.id, { status: 'active', source: 'stop' });
    await expect(dot).toHaveAttribute('data-status', 'active');
    await expect(dot).toHaveCSS('background-color', 'rgb(74, 222, 128)'); // --accent/--ok
  } finally { await srv.stop(); }
});
```

- [ ] **Step 1b: Guard the naming re-key in `hooks.spec.js`.** The naming re-key is the real regression risk. Inspect `hooks.spec.js`: confirm its Stop simulation posts `{source:'stop'}` (not a bare `{status:'idle'}`). If it posts bare idle, update it to `{status:'active', source:'stop'}` so the first-Stop naming path is exercised and the spec stays meaningful. This spec — not the UI spec above — is what proves auto-naming survived the re-key.

- [ ] **Step 2: Run**

Run: `npx playwright test test/e2e/status-working.spec.js`
Expected: pass.

- [ ] **Step 3: Commit**

```bash
git add test/e2e/status-working.spec.js test/e2e/hooks.spec.js
git commit -m "test(e2e): working/active status transitions"
```

---

# Phase E — Notes & Files tabs (issue 6)

### Task E1: NotesTab (markdown scratchpad → session vault dir)

**Files:**
- Create: `web/src/components/tabs/NotesTab.tsx`
- Modify: `web/src/panels/TabbedPanel.tsx`

- [ ] **Step 1: Determine the vault path.** A session's notes live at `projects/<project>/features/<feature>/sessions/<id>/notes.md`, reachable via the existing `/api/vault/*` routes. `session.project`, `session.feature`, `session.id` are on `SessionSummary`.

- [ ] **Step 2: Create `web/src/components/tabs/NotesTab.tsx`**

```tsx
// Per-session markdown scratchpad, saved to the session's vault dir as notes.md
// via the existing /api/vault/* routes. Autosave on blur + explicit Save.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SessionSummary } from '../../types';

const notesPath = (s: SessionSummary) =>
  `projects/${s.project}/features/${s.feature}/sessions/${s.id}/notes.md`;

export default function NotesTab({ session }: { session: SessionSummary }) {
  const path = notesPath(session);
  const [text, setText] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const loadedFor = useRef<string>('');

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/vault/${path}`).then((r) => (r.ok ? r.json() : { content: '' }))
      .then((d) => { if (!cancelled) { setText(typeof d.content === 'string' ? d.content : ''); setDirty(false); loadedFor.current = path; } })
      .catch(() => { if (!cancelled) { setText(''); setDirty(false); } });
    return () => { cancelled = true; };
  }, [path]);

  const save = useCallback(async () => {
    setSaving(true);
    try {
      await fetch(`/api/vault/${path}`, { method: 'PUT',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: text }) });
      setDirty(false);
    } finally { setSaving(false); }
  }, [path, text]);

  return (
    <div className="h-full flex flex-col" data-testid="notes-tab">
      <div className="flex items-center gap-2 px-3 py-1.5 border-b border-border-1 shrink-0">
        <span className="text-text-3 text-[10px] font-mono"># notes.md</span>
        <span className={'text-[10px] font-mono ' + (dirty ? 'text-warn' : 'text-ok')}>● {dirty ? 'unsaved' : 'saved'}</span>
        <button type="button" data-testid="notes-save" onClick={save} disabled={saving || !dirty}
          className="ml-auto px-2 py-0.5 rounded-sm border border-border-2 text-text-1 text-xs font-mono hover:border-accent disabled:opacity-50 transition-colors">
          {saving ? 'saving…' : 'Save'}
        </button>
      </div>
      <textarea
        data-testid="notes-textarea"
        value={text}
        onChange={(e) => { setText(e.target.value); setDirty(true); }}
        onBlur={() => { if (dirty) save(); }}
        placeholder="Notes for this session…"
        className="flex-1 min-h-0 resize-none bg-bg-0 text-text-1 font-mono text-xs p-3 outline-none"
      />
    </div>
  );
}
```

- [ ] **Step 3: Register in TabbedPanel.tsx** — import and register:
```tsx
import NotesTab from '../components/tabs/NotesTab';
setTabComponent('notes', NotesTab);
```

- [ ] **Step 4: Build**

Run: `npm run build`
Expected: success.

- [ ] **Step 5: Commit**

```bash
git add web/src/components/tabs/NotesTab.tsx web/src/panels/TabbedPanel.tsx
git commit -m "feat(ui): Notes tab — per-session markdown scratchpad (issue 6)"
```

### Task E2: Server — session cwd file browser

**Files:**
- Create: `lib/sessionFiles.js`
- Modify: `server.js`

- [ ] **Step 1: Create `lib/sessionFiles.js`** (safe list/read rooted at a session's cwd — mirrors `files-router.js`'s traversal guard):

```js
// Safe list/read rooted at a session's cwd. Path-traversal guarded like the vault
// files-router: the resolved path must stay inside the session cwd.
const fs = require('fs');
const path = require('path');

function safeResolve(root, rel) {
  rel = rel || '';
  const abs = path.resolve(root, '.' + path.sep + rel);
  if (abs !== root && !abs.startsWith(root + path.sep)) return null;
  let probe = abs;
  while (probe !== root && !fs.existsSync(probe)) probe = path.dirname(probe);
  try {
    const real = fs.realpathSync(probe), realRoot = fs.realpathSync(root);
    if (real !== realRoot && !real.startsWith(realRoot + path.sep)) return null;
  } catch { /* fall through */ }
  return abs;
}

// Skip noisy dirs in listings.
const SKIP = new Set(['.git', 'node_modules', '.DS_Store']);

function listDir(root, rel) {
  const abs = safeResolve(root, rel);
  if (!abs) return null;
  const st = fs.statSync(abs);
  if (!st.isDirectory()) return null;
  return fs.readdirSync(abs, { withFileTypes: true })
    .filter((e) => !SKIP.has(e.name))
    .map((e) => ({ name: e.name, type: e.isDirectory() ? 'dir' : 'file' }))
    .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
}

function readFileSafe(root, rel, maxBytes = 512 * 1024) {
  const abs = safeResolve(root, rel);
  if (!abs) return null;
  const st = fs.statSync(abs);
  if (st.isDirectory()) return null;
  const buf = fs.readFileSync(abs);
  const truncated = buf.length > maxBytes;
  return { content: buf.slice(0, maxBytes).toString('utf8'), truncated, bytes: st.size };
}

module.exports = { listDir, readFileSafe };
```

- [ ] **Step 2: Add routes in server.js** (near the other `/api/sessions/:id/*` routes). Use `session.cwd` as the root:

```js
const sessionFiles = require('./lib/sessionFiles');

app.get('/api/sessions/:id/files', (req, res) => {
  const session = sessions.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'no such session' });
  const entries = sessionFiles.listDir(session.cwd, req.query.path || '');
  if (entries == null) return res.status(400).json({ error: 'bad path' });
  res.json({ path: req.query.path || '', entries });
});

app.get('/api/sessions/:id/file', (req, res) => {
  const session = sessions.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'no such session' });
  if (!req.query.path) return res.status(400).json({ error: 'path required' });
  const out = sessionFiles.readFileSafe(session.cwd, req.query.path);
  if (out == null) return res.status(400).json({ error: 'bad path' });
  res.json({ path: req.query.path, ...out });
});
```

- [ ] **Step 3: Commit**

```bash
git add lib/sessionFiles.js server.js
git commit -m "feat(server): per-session cwd file list/read routes (safe-rooted)"
```

### Task E3: FilesTab (cwd browser, read-only)

**Files:**
- Create: `web/src/components/tabs/FilesTab.tsx`
- Modify: `web/src/panels/TabbedPanel.tsx`
- Test: `test/e2e/notes-files.spec.js`

- [ ] **Step 1: Create `web/src/components/tabs/FilesTab.tsx`**

```tsx
// Per-session working-directory browser (read-only). Lists session.cwd via the
// /api/sessions/:id/files route; clicking a file shows it in a monospace viewer.
import { useCallback, useEffect, useState } from 'react';
import type { SessionSummary } from '../../types';

interface Entry { name: string; type: 'file' | 'dir' }

function Node({ sessionId, name, rel, type, depth, onOpen, selected }: {
  sessionId: string; name: string; rel: string; type: 'file' | 'dir'; depth: number;
  onOpen: (rel: string) => void; selected: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [children, setChildren] = useState<Entry[] | null>(null);
  useEffect(() => {
    if (type === 'dir' && open && children == null) {
      fetch(`/api/sessions/${sessionId}/files?path=${encodeURIComponent(rel)}`)
        .then((r) => r.json()).then((d) => setChildren(d.entries || [])).catch(() => setChildren([]));
    }
  }, [type, open, children, rel, sessionId]);
  return (
    <div>
      <button type="button" data-testid={`files-node-${rel}`}
        onClick={() => (type === 'dir' ? setOpen((v) => !v) : onOpen(rel))}
        style={{ paddingLeft: `${6 + depth * 12}px` }}
        className={'w-full flex items-center gap-1.5 px-1.5 py-0.5 text-left font-mono text-xs rounded-sm transition-colors ' +
          (selected === rel ? 'bg-bg-2 text-text-1 border border-accent' : 'text-text-2 hover:text-text-1 hover:bg-bg-2/50 border border-transparent')}>
        <span className="w-3 shrink-0 text-text-3">{type === 'dir' ? (open ? '▾' : '▸') : '·'}</span>
        <span className="truncate">{name}</span>
      </button>
      {type === 'dir' && open && children?.map((c) => (
        <Node key={c.name} sessionId={sessionId} name={c.name} rel={`${rel}/${c.name}`}
          type={c.type} depth={depth + 1} onOpen={onOpen} selected={selected} />
      ))}
    </div>
  );
}

export default function FilesTab({ session }: { session: SessionSummary }) {
  const [roots, setRoots] = useState<Entry[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [body, setBody] = useState('');
  const [truncated, setTruncated] = useState(false);

  useEffect(() => {
    setRoots(null); setSelected(null); setBody('');
    fetch(`/api/sessions/${session.id}/files?path=`).then((r) => r.json())
      .then((d) => setRoots(d.entries || [])).catch(() => setRoots([]));
  }, [session.id]);

  const open = useCallback((rel: string) => {
    setSelected(rel);
    fetch(`/api/sessions/${session.id}/file?path=${encodeURIComponent(rel)}`).then((r) => r.json())
      .then((d) => { setBody(d.content || ''); setTruncated(!!d.truncated); }).catch(() => setBody(''));
  }, [session.id]);

  return (
    <div className="h-full flex flex-col" data-testid="files-tab">
      <div className="px-3 py-1.5 border-b border-border-1 text-text-3 text-[10px] font-mono shrink-0"># {session.cwd}</div>
      <div className="flex-1 min-h-0 flex">
        <div className="w-1/2 min-w-0 overflow-auto border-r border-border-1 py-1 px-1" data-testid="files-tree">
          {roots == null && <div className="px-2 py-1 text-text-3 text-xs">loading…</div>}
          {roots?.map((e) => (
            <Node key={e.name} sessionId={session.id} name={e.name} rel={e.name}
              type={e.type} depth={0} onOpen={open} selected={selected} />
          ))}
        </div>
        <div className="w-1/2 min-w-0 overflow-auto" data-testid="files-viewer">
          {selected
            ? <pre className="text-text-1 font-mono text-[11px] p-2 whitespace-pre-wrap break-all">{body}{truncated && '\n…[truncated]'}</pre>
            : <div className="h-full grid place-items-center text-text-3 text-xs font-mono">select a file</div>}
        </div>
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Register in TabbedPanel.tsx**:
```tsx
import FilesTab from '../components/tabs/FilesTab';
setTabComponent('files', FilesTab);
```

- [ ] **Step 3: Update `shell-layout.spec.js` test 5.** It currently asserts `notes`/`files` show stub labels. Both are now real components — remove those two from the stub-label assertion (the loop should now have no remaining stub tabs; either delete the test or assert the Notes/Files tabs render their real content). Replace with: clicking `tab-notes` shows `[data-testid="notes-tab"]`, clicking `tab-files` shows `[data-testid="files-tab"]`.

- [ ] **Step 4: Write `test/e2e/notes-files.spec.js`**

```js
const { test, expect } = require('@playwright/test');
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');
const CWD = process.cwd();
test.beforeAll(() => { execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' }); });

async function newSession(baseURL) {
  const r = await fetch(`${baseURL}/api/sessions`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: CWD, cmd: 'cat' }) });
  return r.json();
}

test('Notes tab saves to the session vault dir and persists', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="tabbed-panel"]');
    await page.locator('[data-testid="tab-notes"]').click();
    await page.locator('[data-testid="notes-textarea"]').fill('remember the milk');
    await page.locator('[data-testid="notes-save"]').click();
    await expect(page.locator('[data-testid="notes-tab"]')).toContainText('saved');
    // Round-trips through the vault REST.
    const vp = `projects/${s.project}/features/${s.feature}/sessions/${s.id}/notes.md`;
    const got = await (await fetch(`${srv.baseURL}/api/vault/${vp}`)).json();
    expect(got.content).toContain('remember the milk');
  } finally { await srv.stop(); }
});

test('Files tab lists the session cwd and opens a file', async ({ page }) => {
  const srv = await startServer();
  try {
    await newSession(srv.baseURL);
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="tabbed-panel"]');
    await page.locator('[data-testid="tab-files"]').click();
    // CWD is the repo root; package.json is present.
    await expect(page.locator('[data-testid="files-node-package.json"]')).toBeVisible();
    await page.locator('[data-testid="files-node-package.json"]').click();
    await expect(page.locator('[data-testid="files-viewer"]')).toContainText('"name"');
  } finally { await srv.stop(); }
});
```

- [ ] **Step 5: Run**

Run: `npx playwright test test/e2e/notes-files.spec.js test/e2e/shell-layout.spec.js`
Expected: pass.

- [ ] **Step 6: Commit**

```bash
git add web/src/components/tabs/FilesTab.tsx web/src/panels/TabbedPanel.tsx test/e2e/notes-files.spec.js test/e2e/shell-layout.spec.js
git commit -m "feat(ui): Files tab — read-only session cwd browser (issue 6)"
```

---

# Phase F — Vault renders any format + editing (issue 9)

### Task F1: Raw mode on the vault file route

**Files:**
- Modify: `lib/vault/files-router.js`
- Test: `test/e2e/vault-files.spec.js` (extend)

- [ ] **Step 1:** In `files-router.js`, in the `GET /api/vault/*` handler, before reading as utf8, handle `?raw=1` by streaming the file as a Buffer with a Content-Type derived from the extension:

```js
const MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};
// …inside the GET handler, after the isDirectory() branch, before the utf8 read:
if (req.query.raw) {
  const ext = path.extname(abs).toLowerCase();
  res.type(MIME[ext] || 'application/octet-stream');
  return res.send(fs.readFileSync(abs)); // Buffer, correct Content-Type
}
```
  Ensure `const path = require('path');` is present (it is).

- [ ] **Step 2: Extend `test/e2e/vault-files.spec.js`** with a raw-mode assertion (write an html file via PUT, GET ?raw=1, assert text/html + body):

```js
test('raw mode returns bytes with a content-type from the extension', async () => {
  const srv = await startServer();
  try {
    await fetch(`${srv.baseURL}/api/vault/x/page.html`, { method: 'PUT',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: '<h1>hi</h1>' }) });
    const res = await fetch(`${srv.baseURL}/api/vault/x/page.html?raw=1`);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(await res.text()).toContain('<h1>hi</h1>');
  } finally { await srv.stop(); }
});
```

- [ ] **Step 3: Run**

Run: `npx playwright test test/e2e/vault-files.spec.js`
Expected: pass.

- [ ] **Step 4: Commit**

```bash
git add lib/vault/files-router.js test/e2e/vault-files.spec.js
git commit -m "feat(server): ?raw=1 vault file mode (bytes + content-type) — fixes images & html iframe"
```

### Task F2: VaultPage renders md / html / image / text-code

**Files:**
- Modify: `web/src/pages/VaultPage.tsx`
- Test: `test/e2e/vault-formats.spec.js`

- [ ] **Step 1: Classify the file type.** Replace the `'md' | 'html' | null` `fileType` with a wider union and a classifier:

```tsx
type FileKind = 'md' | 'html' | 'image' | 'text' | 'binary';
const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'];
const TEXT_EXT = ['json', 'js', 'ts', 'tsx', 'css', 'txt', 'yml', 'yaml', 'sh', 'py', 'toml', 'xml', 'csv', 'log'];
function classify(rel: string): FileKind {
  const ext = (rel.split('.').pop() || '').toLowerCase();
  if (ext === 'md') return 'md';
  if (ext === 'html' || ext === 'htm') return 'html';
  if (IMAGE_EXT.includes(ext)) return 'image';
  if (TEXT_EXT.includes(ext)) return 'text';
  return 'binary';
}
```
  In `onOpen`, set `fileType = classify(relPath)`; for `text` and `html`, load the content (reuse `getFile`) into a new `codeText` state; for `image`/`binary` no content fetch.

- [ ] **Step 2: Render branches** in the `data-testid="vault-body"` area. Keep the md editor branch as-is. Add:
  - `html` → a raw-source code editor (textarea, editable + Save via `putFile`) plus a live preview iframe `src={`/api/vault/${selected}?raw=1`}` with a Code/Preview toggle (reuse the existing `mode` state: `edit` shows the textarea, `preview` shows the iframe).
  - `image` → `<img data-testid="vault-image" src={`/api/vault/${selected}?raw=1`} className="max-w-full max-h-full m-auto block" />`.
  - `text` → an editable monospace textarea (Save via `putFile`), `data-testid="vault-code"`.
  - `binary` → a "binary file — N bytes" notice with a download link to `?raw=1`.

```tsx
{fileType === 'image' && selected && (
  <div className="h-full overflow-auto grid place-items-center bg-bg-0">
    <img data-testid="vault-image" src={`/api/vault/${selected}?raw=1`} alt={selected} className="max-w-full max-h-full" />
  </div>
)}
{(fileType === 'text' || (fileType === 'html' && mode === 'edit')) && selected && (
  <textarea
    data-testid="vault-code"
    value={codeText}
    onChange={(e) => { setCodeText(e.target.value); setDirty(true); }}
    className="h-full w-full resize-none bg-bg-0 text-text-1 font-mono text-xs p-3 outline-none"
  />
)}
{fileType === 'html' && mode === 'preview' && selected && (
  <iframe data-testid="vault-html-iframe" title={selected} src={`/api/vault/${selected}?raw=1`}
    className="w-full h-full bg-white" style={{ border: '2px solid var(--border-2)' }} />
)}
```

- [ ] **Step 3: Save path for code/html.** Update `onSave` so that when `fileType === 'text' || fileType === 'html'`, it `putFile(selected, codeText)` (not the markdown reassembly). Show the Save button for `text`/`html`, not only `md` (currently gated on `showEditor`). Show the Edit/Preview toggle for `md` and `html`.

- [ ] **Step 4: Write `test/e2e/vault-formats.spec.js`**

```js
const { test, expect } = require('@playwright/test');
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');
test.beforeAll(() => { execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' }); });

async function putVault(baseURL, rel, content) {
  return fetch(`${baseURL}/api/vault/${rel}`, { method: 'PUT',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content }) });
}

test('a .json file opens in an editable code view and round-trips on save', async ({ page }) => {
  const srv = await startServer();
  try {
    await putVault(srv.baseURL, 'data/config.json', '{"a":1}');
    await page.goto(srv.baseURL);
    await page.locator('[data-testid="rail-global-vault"]').click();
    await page.waitForSelector('[data-testid="vault-tree"]');
    await page.locator('[data-testid="vault-node-data"]').click();
    await page.locator('[data-testid="vault-node-data/config.json"]').click();
    const code = page.locator('[data-testid="vault-code"]');
    await expect(code).toHaveValue('{"a":1}');
    await code.fill('{"a":2}');
    await page.locator('[data-testid="vault-save"]').click();
    const got = await (await fetch(`${srv.baseURL}/api/vault/data/config.json`)).json();
    expect(got.content).toBe('{"a":2}');
  } finally { await srv.stop(); }
});

test('an .html file renders in the preview iframe (not JSON)', async ({ page }) => {
  const srv = await startServer();
  try {
    await putVault(srv.baseURL, 'p.html', '<h1 id="x">Hi</h1>');
    await page.goto(srv.baseURL);
    await page.locator('[data-testid="rail-global-vault"]').click();
    await page.waitForSelector('[data-testid="vault-tree"]');
    await page.locator('[data-testid="vault-node-p.html"]').click();
    await page.locator('[data-testid="vault-mode-preview"]').click();
    const frame = page.frameLocator('[data-testid="vault-html-iframe"]');
    await expect(frame.locator('#x')).toHaveText('Hi');
  } finally { await srv.stop(); }
});
```

- [ ] **Step 5: Run**

Run: `npx playwright test test/e2e/vault-formats.spec.js test/e2e/vault-ui.spec.js`
Expected: pass (vault-ui.spec.js still green for md).

- [ ] **Step 6: Commit**

```bash
git add web/src/pages/VaultPage.tsx test/e2e/vault-formats.spec.js
git commit -m "feat(ui): vault renders/edit md, html, images, json/text/code (issue 9)"
```

---

# Phase G — Move session to a feature (issue 8)

### Task G1: "Move to feature…" in the session menu

**Files:**
- Modify: `web/src/components/SessionMenuBar.tsx`
- Test: `test/e2e/move-session.spec.js`

- [ ] **Step 1:** Add `'move'` to the `MenuAction` union and a menu item `['move', 'Move to feature…']` in the `⋯` list (before `close`). Add `const dialog = useDialog();` (already added in A2).

- [ ] **Step 2:** Handle it in `action()`:

```tsx
else if (kind === 'move') {
  const res = await fetch(`/api/features?project=${encodeURIComponent(session.project)}`);
  const features: string[] = res.ok ? await res.json() : ['Unfiled'];
  const choice = await dialog.pick({
    title: 'Move to feature',
    options: features.map((f) => ({ value: f, label: f })),
    allowCreate: true,
  });
  if (!choice) return;
  await post(`/api/sessions/${session.id}/move`, { feature: choice });
  onChanged && onChanged();
  return;
}
```
  NOTE: `/api/features` is keyed by the vault project segment; pass `session.project` (the segment), matching how `App.tsx` calls it with `activeProject.path` — verify which the route expects and use the correct value. (The route's `project` param is the segment; `session.project` is the segment.)

- [ ] **Step 3: Write `test/e2e/move-session.spec.js`**

```js
const { test, expect } = require('@playwright/test');
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');
const CWD = process.cwd();
test.beforeAll(() => { execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' }); });

test('move a session to another feature via the ⋯ menu', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await (await fetch(`${srv.baseURL}/api/sessions`, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: CWD, cmd: 'cat' }) })).json();
    // pre-create a target feature
    await fetch(`${srv.baseURL}/api/features`, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project: s.project, name: 'Auth' }) });
    await page.goto(srv.baseURL);
    await page.waitForSelector(`[data-testid="tree-session-${s.id}"]`);
    await page.locator(`[data-testid="tree-session-${s.id}"]`).click();
    await page.locator('[data-testid="session-menu"]').click();
    await page.locator('[data-testid="menu-move"]').click();
    await page.locator('[data-testid="dialog-option-Auth"]').click();
    // The tree refreshes (tree broadcast) and the session now sits under Auth.
    await expect(page.locator('[data-testid="session-tree"]')).toContainText('Auth');
    await expect.poll(async () =>
      (await (await fetch(`${srv.baseURL}/api/sessions`)).json()).find((x) => x.id === s.id).feature
    ).toBe('Auth');
  } finally { await srv.stop(); }
});
```

- [ ] **Step 4: Run**

Run: `npx playwright test test/e2e/move-session.spec.js`
Expected: pass.

- [ ] **Step 5: Commit**

```bash
git add web/src/components/SessionMenuBar.tsx test/e2e/move-session.spec.js
git commit -m "feat(ui): Move session to another feature (issue 8)"
```

---

# Phase H — Default / empty-state UX (issue 7)

### Task H1: Actionable empty states + friendlier Ops empty

**Files:**
- Modify: `web/src/components/states/Empty.tsx`, `web/src/App.tsx`, `web/src/components/SessionTree.tsx`, `web/src/pages/OpsPage.tsx`

- [ ] **Step 1: Empty.tsx — support a secondary action.** Add optional `secondaryLabel?: string; onSecondary?: () => void;` props and render a second bordered button when provided (same styling as the primary).

```tsx
{secondaryLabel && (
  <button type="button" onClick={onSecondary}
    className="mt-2 px-3 py-1 rounded-sm border border-border-2 text-text-1 hover:border-accent transition-colors">
    {secondaryLabel}
  </button>
)}
```

- [ ] **Step 2: App.tsx — the no-session empty state** (inside the project layout) gets both actions:

```tsx
<Empty
  label="# no session"
  hint={`No sessions in ${activeProject.name} yet.`}
  actionLabel="+ new session"
  onAction={() => spawnSession(activeProject)}
  secondaryLabel="+ new feature"
  onSecondary={addFeature}
/>
```

- [ ] **Step 3: SessionTree.tsx — the per-feature `# empty` line** gets an inline "+ session" affordance (it already has a hover `+` per feature header; ensure the empty `<li># empty</li>` also offers `onAddSession(g.name)`):

```tsx
{g.sessions.length === 0 && (
  <li className="pl-3 py-1 text-[10px] text-text-3 flex items-center gap-2">
    <span># empty</span>
    {!byTag && (
      <button type="button" data-testid={`tree-empty-add-${g.name}`}
        onClick={() => onAddSession && onAddSession(g.name)}
        className="px-1 rounded-sm border border-border-2 text-text-2 hover:border-accent transition-colors">+ session</button>
    )}
  </li>
)}
```

- [ ] **Step 4: OpsPage.tsx — friendlier empty.** Replace the bare `# select an op` (OpsPage.tsx:227) with explanatory copy:

```tsx
<div className="text-center px-6">
  <p className="text-text-2 text-xs"># no op selected</p>
  <p className="text-text-3 text-[11px] mt-1">Ops are background maintenance jobs (summarize, consolidate, rebuild-graph). Pick one from the list to watch it, or trigger one from a session.</p>
</div>
```

- [ ] **Step 5: Confirm the boot default isn't an op view.** `App.tsx` initial `view` is `{ kind: 'global', key: 'home' }` and boot switches to the first session's project — no change needed; just verify (no edit if already correct).

- [ ] **Step 6: Build + run shell spec**

Run: `npm run build && npx playwright test test/e2e/shell-layout.spec.js test/e2e/ops-ui.spec.js`
Expected: pass (update any ops-ui assertion that matched the old `# select an op` text).

- [ ] **Step 7: Commit**

```bash
git add web/src/components/states/Empty.tsx web/src/App.tsx web/src/components/SessionTree.tsx web/src/pages/OpsPage.tsx test/e2e/shell-layout.spec.js test/e2e/ops-ui.spec.js
git commit -m "feat(ui): actionable empty states (+feature/+session); friendlier Ops empty (issue 7)"
```

---

# Phase I — Small-UI sweep (issue 11)

### Task I1: Audit + fix pass

**Files:** various (scoped to findings).

- [ ] **Step 1: Run the full suite first** to establish a green baseline after A–H:

Run: `npm test`
Expected: all specs pass. Fix any regression before sweeping.

- [ ] **Step 2: Audit checklist** — open the app (`npm run build && npm start`, browse `http://127.0.0.1:3000`) and walk every surface. Record concrete findings (do **not** silently fix scope creep — name each). Known candidates to verify/fix:
  - Any remaining stub labels in `TabbedPanel` (only `diff`/`cost`/`artifacts`/`memory`/`notes`/`files` should be real now — confirm no `tab-stub` ever renders).
  - Focus/hover consistency: every interactive control has the 1px-border + accent-on-hover contract.
  - Text overflow/truncation in the tree, breadcrumb, and project cards.
  - Keyboard: `Esc` closes the command palette AND any open modal/menu; Tab order is sane.
  - The connection pill + Disconnected overlay still behave after the layout restructure.
  - Panel collapse (`◨`/`◧`) width transition is smooth and the terminal re-fits (Phase B2 dispatch covers it — verify).
  - The `linkedPaths` "auto-tracked" dot, if still desired, renders somewhere sensible after the rail redesign (or is removed cleanly).

- [ ] **Step 3:** For each finding, make the minimal fix and (where it has observable behavior) add or extend a spec assertion. Keep edits small and reviewable.

- [ ] **Step 4: Re-run the full suite**

Run: `npm test`
Expected: all pass.

- [ ] **Step 5: Commit** (one commit per coherent group of fixes)

```bash
git add -A
git commit -m "fix(ui): small-UI sweep — <name the fixes> (issue 11)"
```

- [ ] **Step 6: Report.** Summarize to the user the list of findings and what was changed (the sweep must be transparent, not silent).

---

## Final verification

- [ ] **Run the whole suite:** `npm test` → all green.
- [ ] **Grep for leftovers:** `grep -rn "window.alert\|window.confirm\|window.prompt\|built by Plan" web/src` → empty.
- [ ] **Manual smoke:** `npm run build && npm start`, then verify each of the 11 issues against the original report.

---

## Self-review (coverage check)

| Spec phase | Issue(s) | Task(s) | Covered |
|---|---|---|---|
| A | 5 | A1, A2 | ✓ modal system + all 8 call sites |
| B | 1, 2, 3 | B1 (overlay), B2 (fit-on-drag) | ✓ |
| C | 4 | C1, C2, C3 | ✓ icon+flyout+grid |
| D | 10 | D1–D4 | ✓ working state, hook, idle-sweep, naming re-key, vocab sweep |
| E | 6 | E1–E3 | ✓ Notes scratchpad + Files cwd browser |
| F | 9 | F1, F2 | ✓ raw mode + md/html/image/text rendering |
| G | 8 | G1 | ✓ move-to-feature |
| H | 7 | H1 | ✓ actionable empties + ops copy |
| I | 11 | I1 | ✓ audit + report |

Regression-risk items explicitly tasked: auto-naming re-key (D2 Step 1), status-vocabulary sweep across client+server (D1, D2 Step 4). HTML-iframe-was-broken fixed by raw mode (F1).

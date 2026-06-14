# Theme 2a — Context-Menu Primitive Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the reusable right-click context-menu primitive the whole app uses, and wire its first consumer — the session row (Open · Rename · Move to feature… · Duplicate · Restart · Close) — end to end.

**Architecture:** A `ContextMenuProvider` (mirroring the existing `DialogProvider`) holds `{x, y, items}` state and renders one positioned menu; a `useContextMenu()` hook returns `openMenu(event, items)`. Items are `{ label, onClick, danger?, disabled?, separator? }`. Dismiss on outside-click / Escape / scroll. Session-row actions reuse the existing REST endpoints (`/api/sessions/:id/{rename,move,duplicate,restart}`, `DELETE /api/sessions/:id`) + `useDialog()`. The vault tree (2b), feature avatars (Theme 3), and artifact pills (Theme 1's unlink) become later consumers of the same primitive.

**Tech Stack:** React+TS (`web/**`), Playwright e2e.

**Green gate:** `npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build && npm test`

---

## File Structure

**Create:**
- `web/src/components/ContextMenu.tsx` — `ContextMenuProvider` + `useContextMenu()` + the `MenuItem` type.

**Modify:**
- `web/src/main.tsx` — wrap the app in `<ContextMenuProvider>` (alongside `DialogProvider`).
- `web/src/components/SessionTree.tsx` — `onContextMenu` on the row → session actions.
- Test: `test/e2e/context-menu.spec.js` (new).

---

## Task 1: The context-menu primitive

**Files:**
- Create: `web/src/components/ContextMenu.tsx`
- Modify: `web/src/main.tsx`
- Test: `test/e2e/context-menu.spec.js`

- [ ] **Step 1: Write the failing test** (new `test/e2e/context-menu.spec.js`)

```javascript
const { test, expect } = require('@playwright/test');
const { startServer } = require('../helpers/server');
const CWD = process.cwd();
async function post(b, p, body) { const r = await fetch(`${b}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }); return { status: r.status, json: await r.json().catch(() => null) }; }
async function newSession(b, extra) { const r = await post(b, '/api/sessions', { path: CWD, cmd: 'cat', ...(extra || {}) }); expect(r.status).toBe(201); return r.json; }

test('context menu: right-click a session row opens a menu; Escape dismisses it', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    await page.goto(`${srv.baseURL}/?session=${s.id}`);
    const row = page.getByTestId(`tree-session-${s.id}`);
    await row.click({ button: 'right' });
    await expect(page.getByTestId('context-menu')).toBeVisible();
    await expect(page.getByTestId('ctx-item-Rename')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('context-menu')).toHaveCount(0);
  } finally { await srv.stop(); }
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx playwright test test/e2e/context-menu.spec.js -g "right-click a session row"`
Expected: FAIL — no `context-menu` element (right-click does nothing app-level).

- [ ] **Step 3: Create `web/src/components/ContextMenu.tsx`**

```typescript
import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';

export interface MenuItem {
  label: string;
  onClick?: () => void;
  danger?: boolean;
  disabled?: boolean;
  separator?: boolean;     // a divider; label ignored
}

interface MenuState { x: number; y: number; items: MenuItem[]; }
type OpenMenu = (e: { clientX: number; clientY: number; preventDefault: () => void }, items: MenuItem[]) => void;

const Ctx = createContext<OpenMenu>(() => {});
export function useContextMenu(): OpenMenu { return useContext(Ctx); }

export function ContextMenuProvider({ children }: { children: ReactNode }) {
  const [menu, setMenu] = useState<MenuState | null>(null);

  const openMenu = useCallback<OpenMenu>((e, items) => {
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY, items });
  }, []);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (ev: KeyboardEvent) => { if (ev.key === 'Escape') { ev.stopPropagation(); close(); } };
    window.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [menu]);

  return (
    <Ctx.Provider value={openMenu}>
      {children}
      {menu && (
        <div
          data-testid="context-menu"
          role="menu"
          className="fixed z-50 min-w-[160px] bg-bg-1 border border-border-2 rounded-md shadow-2xl py-1"
          style={{ left: Math.min(menu.x, window.innerWidth - 180), top: Math.min(menu.y, window.innerHeight - 8 - menu.items.length * 28) }}
          onClick={(e) => e.stopPropagation()}
        >
          {menu.items.map((it, i) =>
            it.separator ? (
              <div key={i} className="h-px bg-border-1 my-1 mx-1.5" />
            ) : (
              <button
                key={i}
                type="button"
                role="menuitem"
                disabled={it.disabled}
                data-testid={`ctx-item-${it.label}`}
                onClick={() => { setMenu(null); it.onClick && it.onClick(); }}
                className={
                  'w-full text-left px-3 py-1 font-mono text-xs transition-colors ' +
                  (it.disabled ? 'text-text-3 cursor-default ' : 'hover:bg-bg-2 ') +
                  (it.danger ? 'text-err' : 'text-text-2 hover:text-text-1')
                }
              >
                {it.label}
              </button>
            ),
          )}
        </div>
      )}
    </Ctx.Provider>
  );
}
```
(Note: `useCallback` import — fix the casing to `useCallback` from 'react'; the line above is a typo to correct during execution.)

- [ ] **Step 4: Wrap the app in `web/src/main.tsx`** — add `<ContextMenuProvider>` inside `<DialogProvider>` (or wherever `<App/>` is mounted):

```tsx
import { ContextMenuProvider } from './components/ContextMenu';
// ...
<DialogProvider>
  <ContextMenuProvider>
    <App />
  </ContextMenuProvider>
</DialogProvider>
```

- [ ] **Step 5: Add the session-row context menu in `SessionTree.tsx`** — import the hook + dialog, then add `onContextMenu` to the row `<li>`:

```typescript
import { useContextMenu } from './ContextMenu';
import { useDialog } from './DialogProvider';
// inside the component:
const openMenu = useContextMenu();
const dialog = useDialog();
const sessionMenu = (s: SessionSummary) => [
  { label: 'Open', onClick: () => onActivate(s.id) },
  { label: 'Rename', onClick: async () => {
      const name = await dialog.prompt('New name:', { title: 'Rename session', default: s.name || s.label });
      if (name) await fetch(`/api/sessions/${s.id}/rename`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
    } },
  { label: 'Move to feature…', onClick: async () => {
      const fid = await dialog.pick({ title: 'Move to feature', options: features.map((f) => ({ value: f.id, label: f.name })) });
      if (fid) await fetch(`/api/sessions/${s.id}/move`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ feature: fid }) });
    } },
  { label: 'Duplicate', onClick: () => fetch(`/api/sessions/${s.id}/duplicate`, { method: 'POST' }) },
  { label: 'Restart', onClick: () => fetch(`/api/sessions/${s.id}/restart`, { method: 'POST' }) },
  { separator: true, label: '' },
  { label: 'Close', danger: true, onClick: () => onCloseSession && onCloseSession(s.id) },
];
```
Then on the `<li>`: `onContextMenu={(e) => openMenu(e, sessionMenu(s))}`. (`features` is already a prop of `SessionTree`; confirm during execution and thread it through if not.)

- [ ] **Step 6: Run the test + typecheck**

Run: `npx playwright test test/e2e/context-menu.spec.js && (cd web && npx tsc -p tsconfig.json --noEmit)`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add web/src/components/ContextMenu.tsx web/src/main.tsx web/src/components/SessionTree.tsx test/e2e/context-menu.spec.js
git commit -m "feat(web): reusable context-menu primitive + session-row right-click actions"
```

---

## Task 2: Session-row actions wired end-to-end

**Files:**
- Test: `test/e2e/context-menu.spec.js`

- [ ] **Step 1: Write the failing test** — right-click → Rename → the row name updates (append)

```javascript
test('context menu: Rename a session via right-click updates the tree row', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    await page.goto(`${srv.baseURL}/?session=${s.id}`);
    // stub the prompt dialog to return a fixed name (the app uses DialogProvider, not window.prompt)
    await page.getByTestId(`tree-session-${s.id}`).click({ button: 'right' });
    await page.getByTestId('ctx-item-Rename').click();
    await page.getByTestId('dialog-prompt-input').fill('renamed-flow');   // confirm the real test-id during execution
    await page.getByTestId('dialog-ok').click();
    await expect(page.getByTestId(`tree-session-${s.id}`)).toContainText('renamed-flow');
  } finally { await srv.stop(); }
});
```

- [ ] **Step 2: Run it**

Run: `npx playwright test test/e2e/context-menu.spec.js -g "Rename a session via right-click"`
Expected: PASS if `DialogProvider`'s prompt exposes `dialog-prompt-input`/`dialog-ok` test-ids; if not, FAIL — then (Step 3) add those `data-testid`s to `DialogProvider.tsx`'s prompt modal and re-run.

- [ ] **Step 3: (if needed) add test-ids to the prompt modal** in `DialogProvider.tsx` (`data-testid="dialog-prompt-input"` on the input, `data-testid="dialog-ok"` on the confirm button) — these are also reused by 2b's vault flows.

- [ ] **Step 4: Run the full gate + commit**

Run: `npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build && npm test`
Expected: PASS.

```bash
git add web/src/components/DialogProvider.tsx test/e2e/context-menu.spec.js
git commit -m "test(web): session-row rename via context menu (end-to-end)"
```

---

## Self-Review

**Spec coverage (§2.2, session-row slice):** the reusable `<ContextMenu>` primitive (Task 1) + the session-row target with Open/Rename/Move/Duplicate/Restart/Close (Tasks 1–2). The other targets reuse this primitive in their own plans: **vault tree → 2b**, **feature avatar (Add repo… / Rename feature) → Theme 3a (adddir plan, Task 4)**, **project (New session here / Adopt transcript) → Theme 3c**, **artifact "＋ Use in" / borrowed pills → Theme 1 sharing** (sharing adds the `addRef` *link* API only — an `Unlink`/`Archive` artifact context action is **deferred**, no `DELETE …/ref` API ships in this pass). **memory note / ops / terminal-selection menus → deferred** (the §2.2 table is the design surface; these consumers are out of scope for the v5 plan set — see the progress file's deferral list).

**Placeholder scan:** none. Execution-time confirmations flagged: the `useCallback` import typo to fix, whether `SessionTree` already receives `features`, and the real `DialogProvider` prompt test-ids.

**Type consistency:** `MenuItem` shape (`label/onClick/danger/disabled/separator`) is used identically by `ContextMenu` and the `sessionMenu` builder; `useContextMenu(): OpenMenu` and `openMenu(e, items)` signatures match across provider and consumer.

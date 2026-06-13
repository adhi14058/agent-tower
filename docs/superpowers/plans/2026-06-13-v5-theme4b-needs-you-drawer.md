# Theme 4b — Needs-You Drawer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Re-house the needs-you queue from a standalone page into a global right slide-in drawer, toggled by the ⚑ rail button from any view, auto-peeking on Home (#12).

**Architecture:** `InboxPage`'s outer frame changes from a full-viewport overlay to fill-parent, so it can live inside a right slide-in drawer (`NeedsYouDrawer`, mirroring `ArtifactDrawer`). The ⚑ rail button toggles `needsYouOpen` in `App` instead of navigating; the standalone `inbox` overlay case is removed from `renderOverlay`. On the Home view the drawer auto-opens. Same data/actions (`onJumpTo`, `onRetryOp`) — just a new home.

**Tech Stack:** React+TS (`web/src/pages/InboxPage.tsx`, new `web/src/components/NeedsYouDrawer.tsx`, `App.tsx`), Playwright e2e.

**Green gate:** `npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build && npm test`

---

## File Structure

**Create:** `web/src/components/NeedsYouDrawer.tsx`

**Modify:**
- `web/src/pages/InboxPage.tsx` — frame becomes `h-full w-full` (fill parent), not `absolute inset-0`.
- `web/src/App.tsx` — `needsYouOpen` state; ⚑ toggles it; auto-open on Home; remove the `inbox` overlay case.
- Test: `test/e2e/needs-you.spec.js` (new).

---

## Task 1: The drawer + rail toggle

**Files:**
- Create: `web/src/components/NeedsYouDrawer.tsx`
- Modify: `web/src/pages/InboxPage.tsx`, `web/src/App.tsx`
- Test: `test/e2e/needs-you.spec.js`

- [ ] **Step 1: Write the failing test** (new `test/e2e/needs-you.spec.js`)

```javascript
const { test, expect } = require('@playwright/test');
const { startServer } = require('../helpers/server');
const CWD = process.cwd();
async function post(b, p, body) { const r = await fetch(`${b}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }); return { status: r.status, json: await r.json().catch(() => null) }; }

test('needs-you: the ⚑ rail button toggles a right drawer from any view (not a full page)', async ({ page }) => {
  const srv = await startServer();
  try {
    await post(srv.baseURL, '/api/sessions', { path: CWD, cmd: 'cat', feature: 'Auth' });
    await page.goto(`${srv.baseURL}/#gallery`);              // a non-home view
    await expect(page.getByTestId('needs-you-drawer')).toHaveCount(0);
    await page.getByTestId('rail-global-inbox').click();      // confirm the real ⚑ button test-id
    await expect(page.getByTestId('needs-you-drawer')).toBeVisible();
    // it's a drawer (does not replace the whole view): the gallery overlay is still mounted behind it
    await expect(page.getByTestId('global-gallery')).toBeVisible();
    await page.getByTestId('needs-you-close').click();
    await expect(page.getByTestId('needs-you-drawer')).toHaveCount(0);
  } finally { await srv.stop(); }
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx playwright test test/e2e/needs-you.spec.js -g "toggles a right drawer"`
Expected: FAIL — ⚑ navigates to a full inbox page; no drawer.

- [ ] **Step 3: Make `InboxPage` fill-parent** — in `web/src/pages/InboxPage.tsx`, change the outer frame (the `absolute inset-0 z-20 bg-bg-0` container, ~line 155) to `className="h-full w-full overflow-auto bg-bg-1"`. (Its grouped-list body is unchanged.)

- [ ] **Step 4: Create `web/src/components/NeedsYouDrawer.tsx`**

```typescript
import { useEffect } from 'react';
import InboxPage from '../pages/InboxPage';

export default function NeedsYouDrawer({ open, onClose, onJumpTo, onRetryOp, refreshSignal }: {
  open: boolean;
  onClose: () => void;
  onJumpTo: (item: any) => void;
  onRetryOp: (id: string) => void;
  refreshSignal: number;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-40 flex justify-end" data-testid="needs-you-drawer">
      <button type="button" aria-label="Close" data-testid="needs-you-scrim" onClick={onClose} className="absolute inset-0 bg-black/40 cursor-default" />
      <div className="relative h-full w-[420px] max-w-[92vw] bg-bg-1 border-l border-border-1 shadow-2xl flex flex-col">
        <div className="flex items-center px-3 py-2 border-b border-border-1 shrink-0">
          <span className="font-mono text-text-1 text-xs">Needs you</span>
          <button type="button" data-testid="needs-you-close" onClick={onClose} className="ml-auto font-mono text-[11px] text-text-2 border border-border-2 rounded-sm px-2 py-0.5 hover:border-accent">✕</button>
        </div>
        <div className="flex-1 min-h-0">
          <InboxPage onJumpTo={onJumpTo} onRetryOp={onRetryOp} refreshSignal={refreshSignal} />
        </div>
      </div>
    </div>
  );
}
```

- [ ] **Step 5: Wire `App.tsx`** — add state, toggle on ⚑, auto-open on Home, remove the inbox overlay case:

```typescript
const [needsYouOpen, setNeedsYouOpen] = useState(false);
// the Rail global handler: route 'inbox' to the drawer instead of a view
// e.g. onSelectGlobal={(key) => key === 'inbox' ? setNeedsYouOpen((v) => !v) : setView({ kind: 'global', key })}
// auto-open on Home:
useEffect(() => { if (view.kind === 'global' && view.key === 'home') setNeedsYouOpen(true); }, [view]);
```
In `renderOverlay()`, delete the `view.key === 'inbox'` case. Render the drawer at the App root (alongside `ArtifactDrawer`):

```tsx
<NeedsYouDrawer open={needsYouOpen} onClose={() => setNeedsYouOpen(false)} onJumpTo={jumpToInboxItem} onRetryOp={retryOp} refreshSignal={insightsRefresh} />
```
Add a `data-testid="rail-global-inbox"` to the ⚑ button in `Rail.tsx` if not present. (Confirm the Rail→App global-select prop name during execution; the inbox key is `'inbox'`.)

- [ ] **Step 6: Run the test + full gate**

Run: `npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build && npm test`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add web/src/components/NeedsYouDrawer.tsx web/src/pages/InboxPage.tsx web/src/App.tsx web/src/components/Rail.tsx test/e2e/needs-you.spec.js
git commit -m "feat(web): needs-you as a global slide-in drawer (⚑ toggles, auto-peek on Home) (#12)"
```

---

## Self-Review

**Spec coverage (§4.2):**
- Standalone Inbox page retired; content re-housed in a drawer → Tasks 3–5 (frameless InboxPage + drawer + removed overlay case). ✓
- ⚑ toggles from any view; auto-peek on Home → Task 5. ✓
- Same grouping/actions (jump/retry/resolve) + data sources → reuses `InboxPage` unchanged internally. ✓

**Placeholder scan:** none. Execution-time confirmations: the exact Rail global-select prop name (to route `'inbox'` → drawer), and the ⚑ button test-id.

**Type consistency:** `NeedsYouDrawer` forwards the exact `InboxPage` props (`onJumpTo`, `onRetryOp`, `refreshSignal`); the App state `needsYouOpen` drives `open`; the inbox `key` is `'inbox'` everywhere.

# P5 — Theme 2a Context-Menu Primitive: Progress

**Branch:** worktree-agent-a2b68221acb5e0ff3  
**Worktree:** agent-a2b68221acb5e0ff3  
**Status:** DONE_WITH_CONCERNS

---

## Work log

### Task 1: ContextMenu primitive + main.tsx wrap

- Created `web/src/components/ContextMenu.tsx` with `ContextMenuProvider`, `useContextMenu()`, and `MenuItem` type.
- Updated `web/src/main.tsx` to import `ContextMenuProvider` and wrap `<App/>` inside `<DialogProvider><ContextMenuProvider><App/></ContextMenuProvider></DialogProvider>`.
- Updated `web/src/components/SessionTree.tsx`:
  - Added `features?: Feature[]` optional prop to `SessionTreeProps`
  - Added imports for `useContextMenu` and `useDialog`
  - Added `sessionMenu(s)` builder inside component body (Open/Rename/Move to feature…/Duplicate/Restart/separator/Close)
  - Added `onContextMenu={(e) => openMenu(e, sessionMenu(s))}` to the session `<li>` row
- Updated `web/src/components/DialogProvider.tsx`: renamed prompt input `data-testid` from `dialog-input` → `dialog-prompt-input` (required by plan, used by Task 2 + later plan 2b).
- Created `test/e2e/context-menu.spec.js` with two tests (right-click opens menu + Escape, and Rename updates tree row).

### Task 2: Dialog test-ids verified

- `dialog-ok` was already present on the confirm/OK button — no change needed.
- `dialog-prompt-input` added (renamed from `dialog-input`) on the prompt text input.

### Typecheck results

- `npm run typecheck` (server): PASS (no output)
- `(cd web && npx tsc -p tsconfig.json --noEmit)` (web): PASS (no output)

---

## REVIEW-ME

### 1. `dialog-input` → `dialog-prompt-input` rename (CONCERN — out-of-lane spec affected)

The plan's Task 2 test uses `dialog-prompt-input`. The real `DialogProvider.tsx` used `dialog-input` (line 106 before this change). `DialogProvider.tsx` IS in my lane, so I renamed it.

**BUT:** `test/e2e/dialogs.spec.js:25` (out-of-lane spec) references the old `dialog-input` testid:
```js
await page.locator('[data-testid="dialog-input"]').fill('Billing');
```
This will break at the wave gate unless the orchestrator renames it to `dialog-prompt-input`. The orchestrator must apply this 1-line fix in `test/e2e/dialogs.spec.js` before running `npm test`.

### 2. Session-row test-id confirmed

`SessionTree.tsx:240` already had `data-testid={`tree-session-${s.id}`}` — no addition needed. This matches the plan's test expectations exactly.

### 3. Test navigation pattern

The plan's test spec used `goto(/?session=${s.id})`. This URL param is NOT handled by the App (confirmed by reading App.tsx) — the app auto-selects the first running session's feature on boot. I changed the test to use `page.goto(srv.baseURL)` + `waitForSelector('[data-testid="tree-session-${s.id}"]')`, matching the established pattern in `persisted-sessions-ui.spec.js` and `artifacts-ui.spec.js`. This is the correct approach.

### 4. `useDialog` import path

The plan said `import { useDialog } from './DialogProvider'`. The real codebase exports `useDialog` from `web/src/hooks/useDialog.ts`, not from `DialogProvider.tsx`. Used the correct import path: `import { useDialog } from '../hooks/useDialog'`.

### 5. `features` prop optional — App.tsx NOT touched

`features?: Feature[]` added as optional prop to `SessionTreeProps`. The `sessionMenu` builder uses `(features ?? [])`. `App.tsx` is out-of-lane; the orchestrator must add `features={features}` to the `<SessionTree>` call in `App.tsx` at merge (currently it won't pass features, so "Move to feature…" shows an empty pick list until then — which is correct, safe behavior).

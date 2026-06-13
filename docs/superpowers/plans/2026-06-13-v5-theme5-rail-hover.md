# Theme 5 — Rail Hover-Expand (+ Memory) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The 52px icon rail expands on hover to reveal labels + feature names, as an overlay (no layout shift), with a pin and a Settings toggle (#17). Memory (#7) ships **no code** — the audit verified the running-log chain is sound.

**Architecture:** The collapsed 52px `<nav>` stays exactly as-is (so terminals/panels never resize). On hover — when `railHoverExpand` is on — an absolutely-positioned expanded panel (~200px, `z-30`) renders over the content, mirroring the rail's buttons with text labels; a 📌 pin keeps it open (persisted to `localStorage`). Gated by the `railHoverExpand` setting (Theme 4a), passed in from `App`.

**Tech Stack:** React+TS (`web/src/components/Rail.tsx`, `App.tsx`), Playwright e2e.

**Green gate:** `npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build && npm test`

---

## File Structure

**Modify:**
- `web/src/components/Rail.tsx` — hover/pin state + the expanded overlay panel; `hoverExpand` prop.
- `web/src/App.tsx` — pass `hoverExpand={settings.railHoverExpand}` to `<Rail>`.
- Test: `test/e2e/rail-hover.spec.js` (new).

---

## Task 1: Hover-expand overlay + pin

**Files:**
- Modify: `web/src/components/Rail.tsx`, `web/src/App.tsx`
- Test: `test/e2e/rail-hover.spec.js`

- [ ] **Step 1: Write the failing test** (new `test/e2e/rail-hover.spec.js`)

```javascript
const { test, expect } = require('@playwright/test');
const { startServer } = require('../helpers/server');
const CWD = process.cwd();

test('rail: hovering expands an overlay with labels; pin keeps it open; content does not shift', async ({ page }) => {
  const srv = await startServer();
  try {
    await fetch(`${srv.baseURL}/api/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: CWD, cmd: 'cat', feature: 'Auth' }) });
    await page.goto(`${srv.baseURL}/`);
    const mainBefore = await page.getByTestId('main-area').boundingBox();
    await expect(page.getByTestId('rail-expanded')).toHaveCount(0);
    await page.getByTestId('rail').hover();
    await expect(page.getByTestId('rail-expanded')).toBeVisible();
    await expect(page.getByTestId('rail-expanded')).toContainText('Gallery'); // a label appears
    // content didn't shift (overlay, not push)
    const mainAfter = await page.getByTestId('main-area').boundingBox();
    expect(Math.abs(mainAfter.x - mainBefore.x)).toBeLessThan(2);
    // pin keeps it open after the mouse leaves
    await page.getByTestId('rail-pin').click();
    await page.getByTestId('main-area').hover();
    await expect(page.getByTestId('rail-expanded')).toBeVisible();
  } finally { await srv.stop(); }
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx playwright test test/e2e/rail-hover.spec.js`
Expected: FAIL — no `rail-expanded` overlay; the rail is fixed 52px with icons only.

- [ ] **Step 3: Add hover/pin + the overlay** in `web/src/components/Rail.tsx`. Add a `hoverExpand` prop (default true), state, and a `data-testid="rail"` + `onMouseEnter`/`onMouseLeave` on the outer `<nav>` (keep its 52px). Build a label map for the global views (reuse the `GLOBAL_VIEWS` `{key, glyph, label}` array) and render the overlay:

```tsx
const [hovered, setHovered] = useState(false);
const [pinned, setPinned] = useState(() => { try { return localStorage.getItem('fleet.rail.pinned') === '1'; } catch { return false; } });
const expanded = hoverExpand && (hovered || pinned);
const togglePin = () => setPinned((v) => { const n = !v; try { localStorage.setItem('fleet.rail.pinned', n ? '1' : '0'); } catch { /* ignore */ } return n; });

// On the outer <nav>: data-testid="rail", onMouseEnter={() => setHovered(true)}, onMouseLeave={() => setHovered(false)}
// After the <nav>, render the overlay (sibling, absolutely positioned so it floats over content):
{expanded && (
  <div data-testid="rail-expanded" onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
    className="absolute left-0 top-0 h-full w-[200px] z-30 bg-bg-1 border-r border-border-1 shadow-2xl flex flex-col py-2 px-2 gap-1">
    {GLOBAL_VIEWS.map((g) => (
      <button key={g.key} type="button" onClick={() => onSelectGlobal(g.key)}
        className="flex items-center gap-2.5 px-2 py-1.5 rounded-sm text-text-2 hover:text-text-1 hover:bg-bg-2 font-mono text-xs">
        <span className="w-4 text-center">{g.glyph}</span><span>{g.label}</span>
      </button>
    ))}
    <div className="h-px bg-border-1 my-1" />
    {features.map((f) => (
      <button key={f.id} type="button" onClick={() => onSelectFeature(f.id)}
        className="flex items-center gap-2.5 px-2 py-1 rounded-sm text-text-2 hover:text-text-1 hover:bg-bg-2 font-mono text-xs">
        <span className="w-5 h-5 grid place-items-center rounded-sm text-[10px]" style={{ background: avatarColor(f.slug || f.id) }}>{initials(f.name)}</span>
        <span className="truncate">{f.name}</span>
      </button>
    ))}
    <button type="button" data-testid="rail-pin" onClick={togglePin} className="mt-auto self-start px-2 py-1 text-text-3 hover:text-text-1 font-mono text-[11px]">{pinned ? '📌 pinned' : '📌 pin'}</button>
  </div>
)}
```
Wrap the `<nav>` + overlay in a `relative` container so `absolute` anchors to the rail's left edge. (Confirm `GLOBAL_VIEWS`/`onSelectGlobal`/`onSelectFeature`/`avatarColor`/`initials` are in scope — they're all already in `Rail.tsx`.)

- [ ] **Step 4: Pass the setting from `App.tsx`** — `<Rail … hoverExpand={settings?.railHoverExpand ?? true} />`, where `settings` is the `/api/settings` fetch from Theme 4a. If Theme 4a isn't merged yet, default the prop to `true` (the test passes either way).

- [ ] **Step 5: Run the test + full gate**

Run: `npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build && npm test`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add web/src/components/Rail.tsx web/src/App.tsx test/e2e/rail-hover.spec.js
git commit -m "feat(web): rail hover-expand overlay (labels + features) with pin; gated by settings (#17)"
```

---

## Task 2: Memory (#7) — no code

- [ ] **Step 1: Confirm the audit verdict (no change ships).** The running-log memory chain was audited end-to-end and verified **sound** (SessionStart preamble + 3-layer digest injection; fleet MCP loaded in user sessions; `remember` → atomic note + digest rebuild + idempotent delta; `UserPromptSubmit` clear-on-read injection; both hooks wired) and is covered by 16 green memory/hooks e2e specs. Auto-approval is handled by `--dangerously-skip-permissions`. The only residual is behavioral (the model choosing to call `remember()`), which the Theme-3b "name your session" preamble + the per-turn capture instruction already nudge. **No implementation task** — this step documents the decision (accept as-is). If memory ever appears not to write, tune the preamble wording (`lib/vault/context.js`), not the wiring.

---

## Self-Review

**Spec coverage (§5.1/§5.2):**
- Rail hover-expand as an **overlay** (no layout shift), labels + feature names, pin, gated by the Settings toggle → Task 1 (the `main-area` no-shift assertion proves overlay-not-push). ✓
- Memory audit → Task 2 (verified sound; no code). ✓

**Placeholder scan:** none. Execution-time confirmations: that `GLOBAL_VIEWS`/`onSelectGlobal`/`avatarColor`/`initials` are the real in-scope identifiers in `Rail.tsx`, and the `settings` source in `App` (defaults to `true` if 4a isn't merged).

**Type consistency:** `hoverExpand: boolean` prop on `Rail`; `expanded = hoverExpand && (hovered || pinned)`; the overlay reuses the same `onSelectGlobal`/`onSelectFeature` callbacks as the collapsed rail, so behavior is identical — only the affordance differs.

---

## All themes planned

The v5 design is now fully decomposed into green-gate-shippable plans:

| Theme | Plans |
|---|---|
| 1 · Artifacts v2 | identity · preview-surfaces · live-server · sharing |
| 2 · Vault/context-menu/commands | context-menu · vault-three-pane · command-system |
| 3 · Feature/Project/Session | adddir-propagation · ai-rename · projects-page |
| 4 · Settings & Dashboard | settings · needs-you-drawer |
| 5 · Loose threads | rail-hover (+ memory: no code) |

**Recommended execution order:** Theme 1 (identity first — the keystone) → 2 (context-menu → vault → commands) → 3 → 4 (settings → drawer) → 5, each ending on the green gate.

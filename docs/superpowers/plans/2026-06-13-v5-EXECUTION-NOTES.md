# Control Tower v5 — Execution Notes (read before executing ANY plan)

These plans are **written, not executed.** Every "Expected: PASS" is a *prediction*; nothing here
is verified until you run it. Treat the plan set as a spec for the work, and let **Theme 1 be the
reality check** — the dozens of "confirm the real test-id / prop name / module during execution"
flags throughout the plans only resolve once code actually runs.

## Build order (do NOT parallelize)

1. **Theme 1** — `identity` → `preview-surfaces` → `live-server` → `sharing`
2. **Theme 2** — `context-menu` → `vault-three-pane` → `command-system`
3. **Theme 3** — `adddir-propagation` → `ai-rename` → `projects-page`
4. **Theme 4** — `settings` → `needs-you-drawer`
5. **Theme 5** — `rail-hover` (memory: no code — audited sound)

Run the green gate between every plan:
`npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build && npm test`

## The cross-plan hazard: shared files

The plans were authored against **today's** snapshot, and several edit the *same* files. A
fresh-subagent-per-task executor has zero context from prior plans, so:

- **Edit additively. Never paste a "full interface / full component" block that silently drops a
  prior plan's fields.** When a step shows a complete literal, treat it as *the fields to ensure
  present*, not a wholesale replace.
- **After Theme 1 lands, re-read each later plan against the real tree** before executing it — the
  snapshot it was written against has moved.

High-traffic files (expect each to be touched by multiple plans — reconcile, don't clobber):

| File | Plans that touch it |
|---|---|
| `web/src/App.tsx` | preview-surfaces, sharing, command-system, projects-page, settings, needs-you-drawer, rail-hover |
| `web/src/types.ts` (`Artifact`, `ServerMessage`) | identity (canonical complete `Artifact`), live-server, sharing, command-system |
| `server/routes/sessions.ts` | identity (resume), adddir-propagation, ai-rename |
| `server/routes/artifacts.ts` | identity, live-server, sharing |
| `mcp/fleet-mcp.js` | command-system (open_picker), ai-rename (rename) |
| `web/src/components/ArtifactViewer.tsx` | identity, preview-surfaces, live-server |
| `web/src/components/SessionTree.tsx` | context-menu (session menu), ai-rename ("Rename with AI") |
| `web/src/components/Rail.tsx` | adddir-propagation (feature-avatar context menu, Task 4), needs-you-drawer (⚑ test-id), rail-hover |
| `web/src/pages/ProjectsPage.tsx` | projects-page (×2 tasks) |
| `skills/fleet-user/**` | command-system (creates it), ai-rename (adds `/rename`) |

The `Artifact` interface is the canonical example: the **identity** plan now defines the *complete*
v5 shape (incl. `url/port/live/borrowed/createdByName`); live-server and sharing only **read** those
fields — they must not re-declare the interface.

## Known deferred / honest-limitation items

- **Live-server proxy (#14b):** proxy-v1 is HTTP + ws passthrough + best-effort `<base href>`.
  Root-absolute asset rewriting / full framework HMR is **deferred**. **Validate the brainstorm
  companion empirically** before calling #14b done — it's the stated primary use case and uses a
  WebSocket; if its assets don't resolve through the subpath proxy, that's the deferred work, not a
  regression.
- **Settings knobs (#13):** only wired knobs are interactive; the rest render a `soon` badge until a
  consumer reads them from `vault/settings.json`. Wiring the remainder (`thumbnails`, `opsCap`, …)
  to their consumers is a follow-on — don't ship inert toggles that look live.
- **Memory (#7):** no code — the running-log chain was audited sound (16 green specs). If it ever
  looks like it isn't writing, tune the preamble wording in `lib/vault/context.js`, not the wiring.

## Recommended executor

Subagent-driven (fresh subagent per task, review between, green gate enforced) — but **sequentially**,
in the order above, re-reading later plans against the post-Theme-1 tree.

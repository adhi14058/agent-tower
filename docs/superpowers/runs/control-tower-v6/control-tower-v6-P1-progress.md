# P1 — §1 Rebrand: Fleet → Agent Tower + fresh vault — progress

## Summary
Clean-break rename of the `fleet` namespace to `tower` across all live code/config:
env `FLEET_*`→`TOWER_*`, MCP server (`fleet`→`tower`, `mcp/fleet-mcp.js`→`mcp/tower-mcp.js`),
ops/user skill plugin dirs, code identifiers, localStorage keys, the vault root default
`~/.fleet/vault`→`~/.agent-tower/vault`, plus README/CLAUDE updates. `fleet-rehome-memory`
op/skill is deliberately LEFT un-renamed (P6 deletes it). No `FLEET_*` fallback.

## Work log
- [P1 · start] Read plan + spec §1 in full. Catalogued every `fleet`/`FLEET` token across
  tracked non-historical files (broad + narrow grep). Confirmed two categories: (1) namespace
  tokens to flip; (2) cosmetic test `mkdtemp` tmpdir prefixes + `ideas.md` prose, both out of
  enumerated scope. Consulted advisor — confirmed approach + flagged that the plan's narrow
  residual grep is under-inclusive (misses lowercase `fleet-<userskill>` names), so the real
  gate is a broad `fleet` triage down to the 3 allowlisted categories.

## REVIEW-ME — decisions made without you

### Manual external-steps checklist (these break SILENTLY — e2e CANNOT catch them)
The rename is repo-scoped (`git ls-files`), but `FLEET_*` can be set **outside** the repo. With
no `FLEET_*` fallback, any of these silently revert behavior on the next boot. The user must do a
manual pass:
- **(a)** Global `~/.claude/settings.json` `env` block — rename any `FLEET_*` keys to `TOWER_*`.
- **(b)** Gitignored `settings.local.json` (repo + global) — same `FLEET_*`→`TOWER_*` rename.
- **(c)** Shell rc / the `clauded` alias environment — any exported `FLEET_*`.
- **(d)** Anything pointing at the **old vault** `~/.fleet/vault` (scripts, backups). New default
  is `~/.agent-tower/vault`; the old `~/.fleet/vault` dir is orphaned (manual `rm` once satisfied).
*(Verified: this repo's tracked `.claude/settings.json` sets no `FLEET_*` — in-repo lockstep is
clean; only out-of-repo locations need the manual pass.)*

### Deliberately-kept `fleet-rehome-memory`
The dead `rehome-memory` op (`skills/fleet-ops/skills/fleet-rehome-memory/`, its
`SLASH_COMMANDS['rehome-memory']` entry in `lib/ops/handlers/semantic.js`, and the
`handlers/semantic.js` registration) is **left un-renamed** per the plan — §7c / P6 deletes it
outright. So `fleet-rehome-memory` strings are an expected residual.

## Open / blocked
(none yet)

## Work log (cont.)
- [P1 · impl] Task 1 git mv: 15 renames (mcp/tower-mcp.js, skills/tower-ops + 3 semantic
  subdirs, skills/tower-user + 7 user subdirs, useTowerSocket.ts). Left fleet-rehome-memory.
- [P1 · impl] Task 2 token replace over 221 tracked non-historical files: FLEET_→TOWER_ (env);
  individual identifiers (useTowerSocket/TowerSocket/withTowerConfig/alreadyTower/__tower*);
  localStorage (tower.{layout,rail,tree}); bare skill tokens (tower-mcp/ops/user + 7 user +
  3 semantic skill names); slash cmds (/tower-consolidate|reconcile|summarize); paths.js
  '.fleet'→'.agent-tower' segment; .mcp.json key fleet→tower + Server name; fleetSocket→
  towerSocket; product brand Fleet→Tower in 160 production+docs files.
- [P1 · verify] Narrow zero-residual grep: CLEAN. Broad `grep -in fleet`: reduced to ONLY the
  3 allowlisted categories (fleet-rehome-memory, ideas.md prose, test mkdtemp/local-var/comment
  cosmetics). Skill-name lockstep verified: dir==name==SLASH_COMMANDS for all tower-* + the
  kept fleet-rehome-memory.
- [P1 · verify] Green gate: server typecheck PASS, web typecheck PASS, build PASS,
  e2e 209 passed / 1 failed (the known baseline artifacts-ui.spec.js:99 — owned by P5, NOT mine).
- [P1 · verify] Boot smoke: hermetic TOWER_VAULT_DIR auto-created + web.json (schemaVersion 2)
  stamped on fresh boot — proves ~/.agent-tower/vault path + TOWER_VAULT_DIR wiring.
- [P1 · spec-review] Fresh general-purpose reviewer → SPEC_OK on loop 1 (all 12 checks verified
  independently; no MISSING/EXTRA/MISMATCH).
- [P1 · code-review] Fresh reviewer → CODE_ISSUES with ONE nit only: sed `\bFleet\b`→Tower
  over-match produced double-word "Tower tower UI" in mcp/tower-mcp.js:55 (orig was "Fleet tower
  UI" — "tower"=pre-existing common noun). Fixed → "Ask the Tower UI". Re-ran mcp-facade.spec
  (3/3 pass), node --check OK. No other defects; rename otherwise clean.
- [P1 · e2e] Final full suite: 209 passed / 1 failed = known baseline artifacts-ui.spec.js:99
  (auto-opened-badge fade — owned by P5, NOT introduced here). Matches pre-P1 baseline exactly.
- [P1 · commit] 04c5af9 "feat(v6): §1 rebrand fleet→tower + ~/.agent-tower vault (clean break)".
  84 files changed (15 git mv renames + token edits). Working tree clean. ZERO residual.

## Final state: DONE
- Spec review: SPEC_OK (loop 1). Code review: CLEAN (1 nit fixed, loop 1). e2e: 209/1-known.
- Namespace freeze proven structurally (skill-name lockstep dir==name==SLASH_COMMANDS, .mcp.json
  key=tower + abs path, Server name=tower) + boot smoke (~/.agent-tower/vault auto-created).

// Pre-accept Claude Code's "Do you trust the files in this folder?" dialog for a project folder.
//
// Claude Code shows that dialog the FIRST time it opens a new folder — and it is NOT suppressed by
// --dangerously-skip-permissions (trust ≠ permissions). The Tower spawns sessions in a headless
// browser PTY, so the dialog would block the agent waiting for a keypress nobody can press. We
// pre-accept it by setting `projects[<abs>].hasTrustDialogAccepted` (and the CLAUDE.md
// external-includes / onboarding flags) in the global ~/.claude.json — the exact store Claude Code
// reads on startup. Best-effort + atomic (temp + rename so a concurrent Claude read never sees a
// half-written file); never throws.
const fs = require('fs');
const os = require('os');
const path = require('path');

const CLAUDE_JSON = path.join(os.homedir(), '.claude.json');

function ensureProjectTrusted(absPath) {
  if (!absPath || typeof absPath !== 'string') return false;
  try {
    const cfg = JSON.parse(fs.readFileSync(CLAUDE_JSON, 'utf8'));
    cfg.projects = cfg.projects || {};
    const e = cfg.projects[absPath] || (cfg.projects[absPath] = {});
    let changed = false;
    const set = (k, v) => { if (e[k] !== v) { e[k] = v; changed = true; } };
    set('hasTrustDialogAccepted', true);
    set('hasClaudeMdExternalIncludesApproved', true);
    set('hasClaudeMdExternalIncludesWarningShown', true);
    if (!(e.projectOnboardingSeenCount > 0)) set('projectOnboardingSeenCount', 1);
    if (!changed) return true;
    const tmp = `${CLAUDE_JSON}.tower-${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2));
    fs.renameSync(tmp, CLAUDE_JSON);
    return true;
  } catch {
    // ~/.claude.json missing/unreadable, or a write race — the dialog may still appear, but we
    // never block the spawn over it.
    return false;
  }
}

// Trust a project folder plus any extra working dirs (feature --add-dir targets can prompt too).
function ensureTrusted(paths) {
  for (const p of new Set((paths || []).filter(Boolean))) ensureProjectTrusted(p);
}

module.exports = { ensureProjectTrusted, ensureTrusted };

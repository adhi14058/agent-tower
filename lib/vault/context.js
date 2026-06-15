// SessionStart context assembly for the flat, scope-as-data vault. Pure assembly
// over existing digest.md files — no LLM. A MISSING digest → that layer is omitted.
// Three layers only (preferences → project → feature); NO session layer (spec C4).
// Plan 2 enriches this with the standing per-turn capture instruction + the
// pending-delta fold-in on startup/clear/resume; Plan 1 ships the 3-layer block.
const fs = require('fs');
const { digestPath } = require('./layout');
const { getWebIndex } = require('./webindex');
const { readAndClearPending } = require('./pending');
const { getSetting } = require('./settings');

// Read a digest.md: { stamp, text } or null. The stamp is the leading
// `as of … · N notes` header written by digest.js#writeDigest.
function readDigestFile(absFile) {
  let raw;
  try { raw = fs.readFileSync(absFile, 'utf8'); } catch { return null; }
  const lines = raw.split('\n');
  let stamp = '';
  let bodyStart = 0;
  // skip an optional `<!-- pinned -->` marker line (Plan 3 editable digest)
  if (lines[0] && lines[0].startsWith('<!-- pinned -->')) { bodyStart = 1; }
  if (lines[bodyStart] && /^as of .+ · \d+ notes/.test(lines[bodyStart])) {
    stamp = lines[bodyStart].trim();
    bodyStart = lines[bodyStart + 1] === '' ? bodyStart + 2 : bodyStart + 1;
  }
  const text = lines.slice(bodyStart).join('\n').trim();
  return { stamp, text };
}

function layerBlock(heading, scope, key) {
  const d = readDigestFile(digestPath(scope, key));
  if (!d) return null;
  const stamp = d.stamp ? `  (${d.stamp})` : '';
  return `## ${heading}${stamp}\n${d.text}`;
}

// The standing per-turn capture instruction (spec §7a routing + §2c refined rename).
// Capture stays in-agent (no API key, no `claude -p`). Scopes are preferences/project/
// feature only — there is NO session scope. Precedence: preferences → project → feature.
const PREAMBLE = `# Tower memory & self-awareness

**Capture once per turn.** After each exchange, call \`remember(scope, line)\` exactly once with the
single most salient *durable* fact — then stop. Skip turns with nothing durable (no ephemeral/transient
state, no restating the obvious).

Scope routing — pick exactly one, **never write the same fact to two scopes**:
- \`preferences\` — true across ALL projects (your working style, conventions you always want). Usually
  surfaced via \`propose_preference\`, not written directly.
- \`project\` — true of the WHOLE repo: architecture invariants, conventions, build/test commands,
  repo-wide gotchas. Reusable across every feature in the repo.
- \`feature\` — this work-thread's decisions, current state, what was tried and why. **Default here.**

Choose \`project\` only when the fact is clearly repo-wide; otherwise \`feature\`. You also have
\`recall(scope, query)\` to look things up.

**Name your session (two phases).** (1) A useful label appears automatically on your first prompt.
(2) After roughly three exchanges, once you understand the work, call \`rename(name)\` ONCE with a
concise <=5-word title **only if the current name still looks auto-generated** — never override a name
you or the user set deliberately.`;

// Assemble the 3-layer SessionStart context block for a session.
// session = { project(pseg), feature(fid), shareMemory, meta.added_dirs }.
// On source ∈ {startup,clear,resume} also FOLD + clear the session's pending deltas
// (§17 backstop: never lose a delta if UserPromptSubmit injection is unavailable).
function buildSessionStartContext(session, { source } = {}) {
  if (!session) return PREAMBLE;
  const project = session.project;
  const feature = session.feature;
  // The per-turn capture preamble (remember/rename instructions) is gated on the
  // `perTurnCapture` setting (Theme 4a, #13): when OFF, the startup context omits it
  // so the agent gets no remember()/rename() standing instruction.
  const parts = [];
  if (getSetting('perTurnCapture', true)) parts.push(PREAMBLE);

  // §7b self-awareness primer — a short, token-frugal orientation so every session knows
  // it runs inside the Tower and which MCP tools it can CALL (rather than guessing). Gated
  // on the `selfAwareness` setting (default on), like the perTurnCapture preamble above.
  if (getSetting('selfAwareness', true)) parts.push(`## about this workspace (Agent Tower)
You run inside **Agent Tower** — a vault of *features* (work-threads) and *projects* (repos) with
3-layer running-log memory (preferences → project → feature). You can call these MCP tools:
\`recall(scope, query)\`, \`list_siblings()\`, \`remember(scope, line)\`, \`rename(name)\`,
\`open_picker(kind)\`, \`propose_preference(line)\`. To answer "what is this / what features exist /
what can it do", actually CALL \`recall\`/\`list_siblings\` — don't guess.`);

  if (source === 'startup' || source === 'clear' || source === 'resume') {
    let pending = '';
    try { pending = readAndClearPending(session.session || session.id); } catch { pending = ''; }
    if (pending && pending.trim()) parts.push(`## pending memory updates\n${pending.trim()}`);
  }

  const prefBlock = layerBlock('preferences', 'preferences', '');
  if (prefBlock) parts.push(prefBlock);

  if (project) {
    const projBlock = layerBlock(`project · ${project}`, 'project', project);
    if (projBlock) parts.push(projBlock);
  }
  if (feature) {
    const featBlock = layerBlock(`feature · ${feature}`, 'feature', feature);
    if (featBlock) parts.push(featBlock);
  }

  // Cross-project: shareMemory ON + an added dir maps to a tracked project with a digest.
  const shareMemory = session.shareMemory != null ? session.shareMemory
    : (session.meta && session.meta.shareMemory);
  const addedDirs = session.addedDirs || (session.meta && session.meta.added_dirs) || [];
  if (shareMemory === true && Array.isArray(addedDirs)) {
    const projects = (getWebIndex().projects) || {};
    for (const dir of addedDirs) {
      // find a tracked pseg whose path === dir
      const entry = Object.values(projects).find((p) => p.path === dir);
      const seg = entry && entry.pseg;
      if (!seg || seg === project) continue;
      const block = layerBlock(`shared · ${seg}`, 'project', seg);
      if (block) parts.push(block);
    }
  }

  return parts.join('\n\n');
}

module.exports = { buildSessionStartContext, readDigestFile };

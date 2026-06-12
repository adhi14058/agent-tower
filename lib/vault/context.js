// SessionStart context assembly (Task 5). Pure assembly over existing digest.md
// files — no LLM, no generation. A MISSING digest file → that layer is omitted
// entirely (the feature/project digest GENERATOR is Plan 4; we only inject what
// exists). Plan 1's POST /api/sessions/:id/transcript handler calls
// buildSessionStartContext(session) and returns the block in its response.
const fs = require('fs');
const path = require('path');
const { VAULT_ROOT, projectSegment } = require('./paths');
const { scopeDir, digestPath } = require('./layout');

// Read a digest.md: returns { stamp, text } or null if absent. The stamp is the
// file's leading `as of … · N notes` header (written by digest.js#writeDigest);
// the text is everything after it.
function readDigest(absScopeDir) {
  const file = path.join(absScopeDir, 'digest.md');
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return null; }
  const lines = raw.split('\n');
  let stamp = '';
  let bodyStart = 0;
  if (lines[0] && /^as of .+ · \d+ notes/.test(lines[0])) {
    stamp = lines[0].trim();
    bodyStart = lines[1] === '' ? 2 : 1;
  }
  const text = lines.slice(bodyStart).join('\n').trim();
  return { stamp, text };
}

function layerBlock(heading, absScopeDir) {
  const d = readDigest(absScopeDir);
  if (!d) return null; // missing digest -> omit the whole layer
  const stamp = d.stamp ? `  (${d.stamp})` : '';
  return `## ${heading}${stamp}\n${d.text}`;
}

// Resolve an added dir to a tracked vault project segment (path-keyed). Returns the
// segment string (used to read its project digest) or null.
function trackedProjectSegment(addedDir) {
  if (!addedDir || typeof addedDir !== 'string') return null;
  const seg = projectSegment(addedDir);
  const projDir = path.join(VAULT_ROOT, 'projects', seg);
  return fs.existsSync(projDir) ? seg : null;
}

const PREAMBLE = `# Fleet memory
You have remember(scope,text) and recall(scope,query). As you work, capture
non-obvious decisions, gotchas, and durable facts with remember, choosing the
scope (session / feature / project) by how broadly the fact applies.

Precedence: session > feature > project > preferences.`;

// Assemble the SessionStart context block for a session. session = the registry
// object { project, feature, id/session, shareMemory, addedDirs / meta.added_dirs }.
function buildSessionStartContext(session) {
  if (!session) return PREAMBLE;
  const project = session.project;
  const feature = session.feature;
  const sid = session.session || session.id;
  const desc = { project, feature, session: sid };

  const parts = [PREAMBLE];

  // broad -> specific: preferences, project, feature, session.
  const prefBlock = layerBlock('preferences', path.join(VAULT_ROOT, 'preferences'));
  if (prefBlock) parts.push(prefBlock);

  const projBlock = layerBlock(`project: ${project}`, scopeDir('project', desc));
  if (projBlock) parts.push(projBlock);

  const featBlock = layerBlock(`feature: ${feature}`, scopeDir('feature', desc));
  if (featBlock) parts.push(featBlock);

  const sessBlock = layerBlock('session', scopeDir('session', desc));
  if (sessBlock) parts.push(sessBlock);

  // Cross-project gating: only if shareMemory is ON and an added dir maps to a
  // tracked project that HAS a digest. Otherwise inject nothing cross-project.
  const shareMemory = session.shareMemory != null ? session.shareMemory
    : (session.meta && session.meta.shareMemory);
  const addedDirs = session.addedDirs || (session.meta && session.meta.added_dirs) || [];
  if (shareMemory && Array.isArray(addedDirs)) {
    for (const dir of addedDirs) {
      const seg = trackedProjectSegment(dir);
      if (!seg || seg === project) continue;
      const block = layerBlock(`shared: ${seg}`, path.join(VAULT_ROOT, 'projects', seg));
      if (block) parts.push(block);
    }
  }

  return parts.join('\n\n');
}

module.exports = { buildSessionStartContext, readDigest };

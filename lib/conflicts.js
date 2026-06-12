// Conflict detection + mechanical resolution. A "conflict" is a note that declares
// `supersedes: <target(s)>` (the WINNER) over an earlier note (the LOSER). The list
// surfaces unresolved conflicts; resolve does the mechanical `superseded-by`
// annotation on the losing side (or writes a new superseding note, or signals the
// server to spawn a reconcile agent). NOTHING is ever hard-deleted (invariant 9):
// superseded notes carry the annotation so they drop out of the digest and render
// faded. Frontmatter uses the spec-verbatim hyphenated keys (`superseded-by`).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ARCHIVE_DIRNAME } = require('./vault/policy');

// --- tiny frontmatter parse / serialize (no dependency) ---------------------

function parseFrontmatter(text) {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text);
  if (!m) return { fm: {}, body: text };
  const fm = {};
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(':');
    if (i === -1) continue;
    const k = line.slice(0, i).trim();
    const raw = line.slice(i + 1).trim();
    try { fm[k] = JSON.parse(raw); } catch { fm[k] = raw; }
  }
  return { fm, body: m[2] };
}

function serialize(fm, body) {
  return `---\n${Object.entries(fm).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join('\n')}\n---\n${body}`;
}

// Atomic temp+rename (invariant 12): set/overwrite a single frontmatter field.
function writeFrontmatterField(absFile, field, value) {
  const { fm, body } = parseFrontmatter(fs.readFileSync(absFile, 'utf8'));
  fm[field] = value;
  const tmp = `${absFile}.tmp`;
  fs.writeFileSync(tmp, serialize(fm, body));
  fs.renameSync(tmp, absFile);
}

const conflictId = (loserRel, winnerRel) =>
  crypto.createHash('sha1').update(`${loserRel} ${winnerRel}`).digest('hex').slice(0, 16);

// --- vault traversal --------------------------------------------------------

// Yield each live .md note file in the FLAT memory dirs (skip _archive/, skip a
// digest.md). The flat layout keeps notes under memory/feature/<fid>/, memory/project/
// <pseg>/, and preferences/. Returns absolute paths.
function iterMemoryNotes(vaultRoot) {
  const out = [];
  const listMd = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith('.md') || e.name === 'digest.md') continue;
      out.push(path.join(dir, e.name));
    }
  };
  const listScope = (baseDir) => {
    let entries;
    try { entries = fs.readdirSync(baseDir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (!e.isDirectory() || e.name === ARCHIVE_DIRNAME) continue;
      listMd(path.join(baseDir, e.name));
    }
  };
  listScope(path.join(vaultRoot, 'memory', 'feature'));
  listScope(path.join(vaultRoot, 'memory', 'project'));
  listMd(path.join(vaultRoot, 'preferences'));
  return out;
}

// Map a flat note path to its scope/key (spec v4 scope-as-data):
//   memory/feature/<fid>/...  -> { scope:'feature',     key:fid }
//   memory/project/<pseg>/... -> { scope:'project',     key:pseg }
//   preferences/...           -> { scope:'preferences', key:'' }
// `absNotePath` may be absolute or vault-relative.
function scopeKeyOfNote(absNotePath) {
  const VAULT_ROOT = require('./vault/paths').VAULT_ROOT;
  const relStr = path.isAbsolute(absNotePath) ? path.relative(VAULT_ROOT, absNotePath) : absNotePath;
  const seg = relStr.split(path.sep).join('/').split('/');
  if (seg[0] === 'memory' && (seg[1] === 'feature' || seg[1] === 'project') && seg[2]) {
    return { scope: seg[1], key: seg[2] };
  }
  if (seg[0] === 'preferences') return { scope: 'preferences', key: '' };
  return { scope: null, key: null };
}

// Back-compat slash-scope string (used as an op `scope` token). Derived from
// scopeKeyOfNote: `feature/<fid>`, `project/<pseg>`, or `preferences`.
function scopeOfNote(vaultRoot, absNote) {
  const { scope, key } = scopeKeyOfNote(absNote);
  if (scope === 'preferences') return 'preferences';
  if (scope && key) return `${scope}/${key}`;
  return '';
}

// supersedes may be a string or an array of bare note basenames (relative to the
// winner's own memory/ dir).
function supersedesList(fm) {
  const v = fm.supersedes;
  if (!v) return [];
  return Array.isArray(v) ? v.map(String) : [String(v)];
}

const memoryDirOf = (absNote) => path.dirname(absNote);
const rel = (vaultRoot, abs) => path.relative(vaultRoot, abs).split(path.sep).join('/');

function titleOf(absNote) {
  if (!fs.existsSync(absNote)) return null;
  const { fm } = parseFrontmatter(fs.readFileSync(absNote, 'utf8'));
  return fm.title || path.basename(absNote, '.md');
}
function createdOf(absNote) {
  if (!fs.existsSync(absNote)) return null;
  const { fm } = parseFrontmatter(fs.readFileSync(absNote, 'utf8'));
  return fm.created || null;
}

// --- public API -------------------------------------------------------------

// List every conflict (winner note declares supersedes; loser is the target it
// supersedes). resolved = the loser already carries a `superseded-by` annotation.
// Pending-first (the digest keeps unresolved conflicts up top).
function listConflicts(vaultRoot) {
  const conflicts = [];
  for (const winnerAbs of iterMemoryNotes(vaultRoot)) {
    const { fm } = parseFrontmatter(fs.readFileSync(winnerAbs, 'utf8'));
    const targets = supersedesList(fm);
    if (!targets.length) continue;
    const memDir = memoryDirOf(winnerAbs);
    const scope = scopeOfNote(vaultRoot, winnerAbs);
    for (const t of targets) {
      const loserAbs = path.join(memDir, path.basename(t));
      if (!fs.existsSync(loserAbs)) continue; // target gone -> nothing to resolve
      const loserRel = rel(vaultRoot, loserAbs);
      const winnerRel = rel(vaultRoot, winnerAbs);
      const loserFm = parseFrontmatter(fs.readFileSync(loserAbs, 'utf8')).fm;
      conflicts.push({
        id: conflictId(loserRel, winnerRel),
        scope,
        winner: winnerRel,
        loser: loserRel,
        winnerTitle: fm.title || path.basename(winnerAbs, '.md'),
        loserTitle: loserFm.title || path.basename(loserAbs, '.md'),
        winnerCreated: fm.created || null,
        loserCreated: loserFm.created || null,
        resolved: Boolean(loserFm['superseded-by']),
      });
    }
  }
  conflicts.sort((a, b) => Number(a.resolved) - Number(b.resolved)); // pending first
  return conflicts;
}

function findConflict(vaultRoot, id) {
  return listConflicts(vaultRoot).find((c) => c.id === id) || null;
}

// Resolve a conflict mechanically (or signal the server to spawn a reconcile agent).
// choice: 'keep-winner' | 'keep-loser' | 'write-your-own' | 'reconcile'.
//   keep-winner    -> annotate the LOSER  with superseded-by + superseded-at.
//   keep-loser     -> annotate the WINNER instead (the loser wins; never deletes).
//   write-your-own -> write a NEW note (supersedes both) + annotate BOTH originals.
//   reconcile      -> annotate nothing; return { spawnReconcile:true } so the server
//                     enqueues a `reconcile` agent op (invariant 9, human-gated).
function resolveConflict(vaultRoot, id, { choice, text, title } = {}) {
  const c = findConflict(vaultRoot, id);
  if (!c) throw Object.assign(new Error('no such conflict'), { code: 404 });

  const loserAbs = path.join(vaultRoot, ...c.loser.split('/'));
  const winnerAbs = path.join(vaultRoot, ...c.winner.split('/'));
  const now = new Date().toISOString();

  if (choice === 'reconcile') {
    return {
      spawnReconcile: true, scope: c.scope, conflictId: id,
      winner: c.winner, loser: c.loser,
    };
  }
  if (choice === 'keep-winner') {
    writeFrontmatterField(loserAbs, 'superseded-by', path.basename(c.winner));
    writeFrontmatterField(loserAbs, 'superseded-at', now);
    return { spawnReconcile: false, annotated: c.loser, annotatedAbs: loserAbs, scope: c.scope };
  }
  if (choice === 'keep-loser') {
    writeFrontmatterField(winnerAbs, 'superseded-by', path.basename(c.loser));
    writeFrontmatterField(winnerAbs, 'superseded-at', now);
    return { spawnReconcile: false, annotated: c.winner, annotatedAbs: winnerAbs, scope: c.scope };
  }
  if (choice === 'write-your-own') {
    if (!text || !String(text).trim()) {
      throw Object.assign(new Error('write-your-own requires text'), { code: 400 });
    }
    const loserBase = path.basename(c.loser);
    const winnerBase = path.basename(c.winner);
    const memDir = memoryDirOf(loserAbs);
    const noteId = `note-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const newAbs = path.join(memDir, `${noteId}.md`);
    const fm = {
      id: noteId,
      title: title && String(title).trim() ? String(title).trim() : 'reconciled note',
      'created-by': 'you',
      created: now,
      supersedes: [loserBase, winnerBase],
    };
    const tmp = `${newAbs}.tmp`;
    fs.writeFileSync(tmp, serialize(fm, String(text)));
    fs.renameSync(tmp, newAbs);
    writeFrontmatterField(loserAbs, 'superseded-by', `${noteId}.md`);
    writeFrontmatterField(loserAbs, 'superseded-at', now);
    writeFrontmatterField(winnerAbs, 'superseded-by', `${noteId}.md`);
    writeFrontmatterField(winnerAbs, 'superseded-at', now);
    return { spawnReconcile: false, newNote: rel(vaultRoot, newAbs), newNoteAbs: newAbs, scope: c.scope };
  }
  throw Object.assign(new Error('unknown resolution choice'), { code: 400 });
}

module.exports = {
  listConflicts, findConflict, resolveConflict, scopeOfNote, scopeKeyOfNote,
  parseFrontmatter, writeFrontmatterField, conflictId, iterMemoryNotes,
};

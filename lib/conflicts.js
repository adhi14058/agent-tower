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

// Yield each .md note file whose PARENT dir is literally `memory` (skip _archive/),
// across projects/**/memory and preferences/. Returns absolute paths.
function iterMemoryNotes(vaultRoot) {
  const out = [];
  const walk = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name === ARCHIVE_DIRNAME) continue; // never index archived notes
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) { walk(abs); continue; }
      if (!e.isFile() || !e.name.endsWith('.md')) continue;
      if (path.basename(dir) === 'memory') out.push(abs);
    }
  };
  walk(path.join(vaultRoot, 'projects'));
  walk(path.join(vaultRoot, 'preferences'));
  return out;
}

// Derive a slash scope (`api/Auth`, `api/Auth/S1`, or `preferences`) from a note's
// absolute path: the name after each projects/features/sessions segment, stopping
// at memory.
function scopeOfNote(vaultRoot, absNote) {
  const rel = path.relative(vaultRoot, absNote).split(path.sep);
  const parts = [];
  for (let i = 0; i < rel.length; i++) {
    const seg = rel[i];
    if (seg === 'memory') break;
    if (seg === 'preferences') { parts.push('preferences'); break; }
    if (seg === 'projects' || seg === 'features' || seg === 'sessions') {
      if (rel[i + 1]) { parts.push(rel[i + 1]); i++; }
    }
  }
  return parts.join('/');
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
  listConflicts, findConflict, resolveConflict, scopeOfNote,
  parseFrontmatter, writeFrontmatterField, conflictId, iterMemoryNotes,
};

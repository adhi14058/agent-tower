// Pure path/derivation helpers over scopePath() (Module 1). No I/O — only path
// joins. These agree byte-for-byte with the spec §4 vault tree.
//
// LEVEL-AWARE (important): scopePath({project}) always appends features/Unfiled,
// which is correct for the *feature default* but WRONG for project-LEVEL notes,
// which live at projects/<p>/memory/ (beside projects/<p>/digest.md). So this
// module resolves the scope-level directory itself per `scope` keyword, then joins
// memory/ + digest.md / notes.md onto it. A session's memory/ sits beside its
// artifacts/ (the FLEET_ARTIFACTS_DIR Module 1 derives), as required.
const path = require('path');
const { VAULT_ROOT, scopePath, sanitizeSeg } = require('./paths');

// The absolute scope-level directory for `scope` keyword + a session descriptor
// { project, feature, session }. session > feature > project; preferences is flat.
function scopeDir(scope, desc = {}) {
  const project = desc.project;
  const feature = desc.feature || 'Unfiled';
  const session = desc.session;
  switch (scope) {
    case 'session':
      return scopePath({ project, feature, session });
    case 'feature':
      return scopePath({ project, feature }); // projects/<p>/features/<f>
    case 'project':
      // projects/<p>  — NOT features/Unfiled (scopePath would force that).
      return path.join(VAULT_ROOT, 'projects', sanitizeSeg(project));
    case 'preferences':
      return path.join(VAULT_ROOT, 'preferences');
    default:
      throw new Error(`unknown scope: ${scope}`);
  }
}

// <scope-dir>/memory  — where atomic notes for that scope live.
function memoryDir(scope, desc) {
  return path.join(scopeDir(scope, desc), 'memory');
}

// <scope-dir>/digest.md  — the mechanical digest for that scope.
function digestPath(scope, desc) {
  return path.join(scopeDir(scope, desc), 'digest.md');
}

// <scope-dir>/notes.md  — the human notes file for that scope.
function notesFile(scope, desc) {
  return path.join(scopeDir(scope, desc), 'notes.md');
}

// preferences/proposed  — the proposed-preferences inbox.
function proposedDir() {
  return path.join(VAULT_ROOT, 'preferences', 'proposed');
}

module.exports = { scopeDir, memoryDir, digestPath, notesFile, proposedDir };

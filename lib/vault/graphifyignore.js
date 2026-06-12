// ensureGraphifyignore: idempotent backstop that writes vault/.graphifyignore if
// absent. The committed vault/.graphifyignore is the canonical copy; this is the
// runtime safety net Plan 5's rebuild-graph op also calls (it imports this rather
// than reimplementing). NEVER overwrites an existing file.
const fs = require('fs');
const path = require('path');
const { GRAPHIFYIGNORE_LINES } = require('./policy');

const GRAPHIFYIGNORE_TEXT = GRAPHIFYIGNORE_LINES.join('\n') + '\n';

function ensureGraphifyignore(vaultRoot) {
  const target = path.join(vaultRoot, '.graphifyignore');
  if (fs.existsSync(target)) return target; // never overwrite
  fs.mkdirSync(vaultRoot, { recursive: true });
  fs.writeFileSync(target, GRAPHIFYIGNORE_TEXT);
  return target;
}

module.exports = { ensureGraphifyignore, GRAPHIFYIGNORE_TEXT };

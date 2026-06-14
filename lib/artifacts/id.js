// Deterministic artifact id: stable across re-registration and the dual registration
// paths (explicit POST + the *.html PostToolUse hook), so they converge on one entry.
const crypto = require('crypto');

function artifactId(createdBy, slug) {
  if (!createdBy || !slug) throw new Error('artifactId requires createdBy + slug');
  return crypto.createHash('sha1').update(`${createdBy}:${slug}`).digest('hex').slice(0, 12);
}

module.exports = { artifactId };

// Durable writes (invariant 12): write `<path>.tmp` then rename over the target.
// A crash leaves at most a stray .tmp, which rebuildManifest() discards on startup.
const fs = require('fs');
const path = require('path');

function atomicWrite(absPath, contents) {
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  const tmp = absPath + '.tmp';
  fs.writeFileSync(tmp, contents);
  fs.renameSync(tmp, absPath); // atomic on a single filesystem
}

function atomicWriteJSON(absPath, obj) {
  atomicWrite(absPath, JSON.stringify(obj, null, 2));
}

module.exports = { atomicWrite, atomicWriteJSON };

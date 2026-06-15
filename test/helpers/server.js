// Boot the REAL server.js on an ephemeral port in a child process, with a
// deterministic CMD backstop (cat). Each test owns its own server so it can pick
// the command + env (e.g. TERM_PROGRAM) independently. The deterministic command
// is normally passed per-session via the POST body `cmd`; CMD here is the default.
//
// CONVENTION (whole suite): graphify / the real html-over-md artifact skill / LLM
// ops are exercised downstream with RECORDED FIXTURES, never the live thing.
const { spawn } = require('child_process');
const net = require('net');
const path = require('path');
const os = require('os');
const fs = require('fs');

const REPO_ROOT = path.join(__dirname, '..', '..');

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

// Start server.js. opts: { cmd = 'cat', env = {}, vaultDir? }.
// Each boot gets a hermetic temp TOWER_VAULT_DIR (cleaned on stop) unless one is
// passed, so tests never touch the real ~/.agent-tower/vault.
async function startServer({ cmd = 'cat', env = {}, vaultDir } = {}) {
  const port = await freePort();
  const createdVault = !vaultDir;
  const vDir = vaultDir || fs.mkdtempSync(path.join(os.tmpdir(), 'tower-vault-'));
  const child = spawn(path.join(REPO_ROOT, 'node_modules', '.bin', 'tsx'), ['server/index.ts'], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      TOWER_VAULT_DIR: vDir,
      TOWER_PROJECTS_JSON: path.join(vDir, 'projects.json'), // hermetic: never touch the repo's projects.json
      // The suite NEVER headless-renders (Plan 4 §7): every POST /api/artifacts would
      // otherwise fire a chromium thumbnail render. Disable by default so no test can
      // accidentally launch a browser; the degrade path + seeded-fixture serving are
      // asserted deterministically. (Gates RENDERING only — serving a seeded thumb.png
      // still works.) A test may still set this explicitly for documentation.
      TOWER_DISABLE_THUMBNAILS: '1',
      ...env,
      PORT: String(port),
      CMD: cmd,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d.toString(); });

  await new Promise((resolve, reject) => {
    // 30s (was 15s): under parallel workers a tsx + node-pty boot can be slow under load.
    const timer = setTimeout(() => reject(new Error('server boot timeout\n' + stderr)), 30000);
    child.stdout.on('data', (d) => {
      if (d.toString().includes('Claude web terminal:')) { clearTimeout(timer); resolve(); }
    });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`server exited early code=${code}\n${stderr}`)); });
  });

  const baseURL = `http://127.0.0.1:${port}`;
  return {
    baseURL,
    wsURL: `ws://127.0.0.1:${port}`,
    port,
    vaultDir: vDir,
    stop() {
      return new Promise((resolve) => {
        const done = () => {
          if (createdVault) { try { fs.rmSync(vDir, { recursive: true, force: true }); } catch { /* ignore */ } }
          resolve();
        };
        if (child.exitCode !== null) return done();
        child.once('exit', done);
        child.kill('SIGTERM');
        setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } done(); }, 2000);
      });
    },
  };
}

module.exports = { startServer, freePort, REPO_ROOT };

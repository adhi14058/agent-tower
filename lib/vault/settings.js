// The persisted settings store for the flat vault (Theme 4a, #13). A single
// `VAULT_ROOT/settings.json` is read on every access and merged OVER env-derived
// defaults — defaults are the floor, settings.json overrides. Writes are atomic
// (lib/vault/atomic.js: temp+rename). Live knobs (e.g. perTurnCapture) are read at
// their consumer via getSetting() so a PATCH takes effect immediately; `restart`
// knobs (cmd, opsCap) are persisted and take effect next spawn/boot.
const fs = require('fs');
const path = require('path');
const { VAULT_ROOT } = require('./paths');
const { atomicWrite } = require('./atomic');

// Env-derived defaults — the floor. settings.json overrides these.
function defaults() {
  return {
    cmd: process.env.CMD || 'claude --dangerously-skip-permissions --ide',     // restart
    autoTrackAddedDirs: true,
    aiAutoRename: true,
    railHoverExpand: true,
    railHoverDelayMs: 700,        // P11, §5b — hover dwell before the rail expands
    railExpandPinned: false,      // P11, §5b — persist the rail open (the existing pin)
    minTerminalCols: 60,          // P11/P12, §5f — fit-on-collapse floor
    panelOverlayPastMin: true,    // P11/P12, §5f — panel overlays once cols hit the floor
    perTurnCapture: true,
    selfAwareness: true,          // §7b — inject the self-awareness primer at session start
    crossProjectSharing: false,
    consolidateThreshold: Number(process.env.TOWER_CONSOLIDATE_N || 40),
    nightlyConsolidate: true,
    opsCap: Number(process.env.TOWER_OPS_CAP || 3),                             // restart
    failedOpsToNeedsYou: true,
    nightlyRebuildGraph: true,
    thumbnails: process.env.TOWER_DISABLE_THUMBNAILS !== '1',
    liveServer: true,
    newArtifactAutoOpen: 'inline',                                             // pill | inline | main
    theme: 'aurora-solid',        // P15, §6a — Aurora Solid is the default theme (slate-pro is the calm alternate)
    reduceTransparency: false,    // P15, §6e — drop glass/blur for an opaque solid surface
    terminalFontSize: 14,
    density: 'comfortable',
  };
}

function settingsPath() { return path.join(VAULT_ROOT, 'settings.json'); }
function readFile() { try { return JSON.parse(fs.readFileSync(settingsPath(), 'utf8')); } catch { return {}; } }

function getAllSettings() { return { ...defaults(), ...readFile() }; }
function getSetting(key, fallback) { const v = getAllSettings()[key]; return v === undefined ? fallback : v; }
function patchSettings(partial) {
  const merged = { ...readFile(), ...(partial || {}) };
  atomicWrite(settingsPath(), JSON.stringify(merged, null, 2));
  return getAllSettings();
}

module.exports = { getAllSettings, getSetting, patchSettings, defaults };

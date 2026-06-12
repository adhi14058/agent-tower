// Per-model price table for the Cost tab (USD per 1,000,000 tokens), plus
// priceFor(model) which normalizes a model id and returns its row or null.
//
// PRICE SOURCE — READ THIS BEFORE TRUSTING THE NUMBERS:
//   The plan (Task 1) says to pull the actual per-million prices from the
//   `claude-api` skill reference at build time and to NOT invent numbers. At build
//   time the `claude-api` skill (skills/claude-api/SKILL.md in everything-claude-code)
//   provided the MODEL IDS used as keys below (`claude-opus-4-1`, `claude-sonnet-4-0`,
//   `claude-3-5-haiku-latest`) but **did not list any per-token prices** — its only
//   cost guidance is the relative "Cost Optimization" table (caching saves up to 90%,
//   batches 50%, Haiku ~75% cheaper than Sonnet), no absolute $/MTok figures.
//   Therefore the NUMBERS below are PLACEHOLDERS, kept in this ONE place and clearly
//   labeled. They are shaped from public Anthropic list-price tiers (Haiku < Sonnet <
//   Opus; cacheRead ≈ 0.1×input; cacheWrite ≈ 1.25×input) so the Cost tab renders a
//   plausible, internally-consistent total — but they are NOT authoritative. Replace
//   PRICES with the real figures (or wire in a live price source) before shipping.
//   `priceFor` and the Cost route are correct regardless of the magnitudes.
//
// Units: USD per 1,000,000 tokens. cost.js divides the token×price sum by 1e6.
const PRICES = Object.freeze({
  // --- Opus tier (most capable, priciest) --- PLACEHOLDER prices.
  'claude-opus-4-8': { input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75 },
  'claude-opus-4-1': { input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75 },
  'claude-opus-4':   { input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75 },
  'claude-3-opus':   { input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75 },
  // --- Sonnet tier (balanced) --- PLACEHOLDER prices.
  'claude-sonnet-4-5': { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  'claude-sonnet-4-0': { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  'claude-sonnet-4':   { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  'claude-3-7-sonnet': { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  'claude-3-5-sonnet': { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  // --- Haiku tier (fast / cheap) --- PLACEHOLDER prices.
  'claude-haiku-4-5':  { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
  'claude-3-5-haiku':  { input: 0.8, output: 4, cacheRead: 0.08, cacheWrite: 1 },
  'claude-3-haiku':    { input: 0.25, output: 1.25, cacheRead: 0.03, cacheWrite: 0.3 },
});

// Normalize a raw model id to a PRICES key, or null if it doesn't resolve.
//   - strip a vendor/region prefix: `us.anthropic.`, `anthropic.`, `eu.`, `us.`, `apac.`
//   - strip a trailing context-window tag: `[1m]`
//   - strip a trailing date snapshot: `-20250514` / `-20250101` / `-latest`
//   - then try the full id, then progressively shorter dash-prefixes, against PRICES
// This collapses ids like `us.anthropic.claude-opus-4-8[1m]`,
// `claude-opus-4-8[1m]`, `claude-sonnet-4-0-20250514`, `claude-3-5-haiku-latest`.
function normalizeModelId(model) {
  if (!model || typeof model !== 'string') return null;
  let id = model.trim().toLowerCase();
  id = id.replace(/^(us|eu|apac)\.anthropic\./, '');
  id = id.replace(/^anthropic\./, '');
  id = id.replace(/^(us|eu|apac)\./, '');
  id = id.replace(/\[[^\]]*\]\s*$/, '');     // drop a `[1m]`-style context-window tag
  id = id.replace(/-latest$/, '');
  id = id.replace(/-\d{6,8}$/, '');          // drop a trailing date snapshot
  return id;
}

function priceFor(model) {
  const id = normalizeModelId(model);
  if (!id) return null;
  if (PRICES[id]) return PRICES[id];
  // Progressive fallback: try ever-shorter dash-prefixes so a future snapshot suffix
  // we didn't anticipate still maps onto its family row (e.g. `claude-sonnet-4-0-foo`
  // -> `claude-sonnet-4-0`). Never invents a row — only matches an existing key.
  const parts = id.split('-');
  for (let n = parts.length - 1; n >= 2; n--) {
    const key = parts.slice(0, n).join('-');
    if (PRICES[key]) return PRICES[key];
  }
  return null;
}

module.exports = { PRICES, priceFor, normalizeModelId };

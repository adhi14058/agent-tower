// Parse usage tokens from a Claude transcript (.jsonl) and price them against the
// bundled per-model table. Usage lives on assistant message records and accumulates
// across the whole transcript, so read line-by-line and sum.
//
// Transcript path resolution mirrors Module 1's naming: a transcriptId resolves
// under ~/.claude/projects/<dir>/<id>.jsonl, OR an absolute path is accepted as-is
// (tests + any caller that already knows the file). We reuse resolveTranscriptFile.
const fs = require('fs');
const readline = require('readline');
const { priceFor } = require('./priceTable');
const { resolveTranscriptFile } = require('./vault/naming');

async function usageFromTranscript(file) {
  const acc = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, model: null, sawUsage: false };
  let stream;
  try { stream = fs.createReadStream(file); } catch { return acc; }
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of rl) {
      let rec;
      try { rec = JSON.parse(line); } catch { continue; }
      const u = (rec && rec.message && rec.message.usage) || (rec && rec.usage);
      if (!u) continue;
      acc.sawUsage = true;
      acc.input += u.input_tokens || 0;
      acc.output += u.output_tokens || 0;
      acc.cacheRead += u.cache_read_input_tokens || 0;
      acc.cacheWrite += u.cache_creation_input_tokens || 0;
      acc.model = (rec.message && rec.message.model) || rec.model || acc.model;
    }
  } catch { /* stream error mid-read -> return what we have */ }
  return acc;
}

// Price a summed usage object. Degrades (never throws) to { available:false, reason }
// when there's no usage in the transcript or the model isn't in the price table.
function priceUsage(usage) {
  if (!usage || !usage.sawUsage) return { available: false, reason: 'no usage fields in transcript' };
  const p = priceFor(usage.model);
  if (!p) return { available: false, reason: `unknown model: ${usage.model || 'n/a'}`, usage };
  const cost = (
    usage.input * p.input
    + usage.output * p.output
    + usage.cacheRead * (p.cacheRead != null ? p.cacheRead : p.input)
    + usage.cacheWrite * (p.cacheWrite != null ? p.cacheWrite : p.input)
  ) / 1e6;
  return {
    available: true,
    model: usage.model,
    usage: {
      input: usage.input, output: usage.output,
      cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite,
    },
    price: p,
    costUsd: Number(cost.toFixed(4)),
  };
}

// End-to-end: resolve the session's transcript and return the priced result. A
// missing transcript degrades to { available:false }.
async function costForSession(session) {
  if (!session) return { available: false, reason: 'no such session' };
  const file = resolveTranscriptFile(session.transcriptId);
  if (!file) return { available: false, reason: 'no transcript for session' };
  const usage = await usageFromTranscript(file);
  return priceUsage(usage);
}

module.exports = { usageFromTranscript, priceUsage, costForSession };

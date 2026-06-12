// First-Stop auto-naming heuristic (Plan 1 is the sole owner). Derive a short
// session label from the first user prompt in the Claude transcript. No LLM, no
// API key — pure text extraction. transcriptId may be a real id (resolved under
// ~/.claude/projects) OR an absolute path to a transcript file (used by tests and
// any caller that already knows the file).
const fs = require('fs');
const os = require('os');
const path = require('path');

function extractText(content) {
  if (!content) return null;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    for (const part of content) {
      if (typeof part === 'string') return part;
      if (part && part.type === 'text' && part.text) return part.text;
    }
  }
  return null;
}

// First user message text from a .jsonl transcript (line-delimited JSON records).
function firstUserPrompt(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return null; }
  for (const line of raw.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    let rec; try { rec = JSON.parse(t); } catch { continue; }
    const role = rec.role || (rec.message && rec.message.role) || rec.type;
    if (role === 'user') {
      const str = extractText((rec.message && rec.message.content) || rec.content || rec.text);
      if (str && str.trim()) return str;
    }
  }
  return null;
}

// Short label: first ~6 words, <= 40 chars.
function labelFromPrompt(prompt) {
  if (!prompt) return null;
  const clean = prompt.replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  const words = clean.split(' ').slice(0, 6).join(' ');
  return words.length > 40 ? words.slice(0, 40).trim() + '…' : words;
}

function resolveTranscriptFile(transcriptId) {
  if (!transcriptId) return null;
  if (path.isAbsolute(transcriptId) && fs.existsSync(transcriptId)) return transcriptId;
  const root = path.join(os.homedir(), '.claude', 'projects');
  let dirs; try { dirs = fs.readdirSync(root); } catch { return null; }
  for (const d of dirs) {
    const f = path.join(root, d, `${transcriptId}.jsonl`);
    if (fs.existsSync(f)) return f;
  }
  return null;
}

function nameFromTranscript(transcriptId) {
  const file = resolveTranscriptFile(transcriptId);
  if (!file) return null;
  return labelFromPrompt(firstUserPrompt(file));
}

module.exports = { nameFromTranscript, firstUserPrompt, labelFromPrompt, resolveTranscriptFile };

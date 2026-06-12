// A tiny ws client for protocol-level assertions: collects every tagged message,
// sends attach/input/resize/resume, and lets a test await predicates or
// accumulated output text for a session.
const WebSocket = require('ws');

function connect(wsURL) {
  const ws = new WebSocket(wsURL);
  const messages = [];
  const listeners = new Set(); // fns called on every message

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    messages.push(msg);
    for (const fn of [...listeners]) fn(msg);
  });

  const outputText = (sessionId) =>
    messages.filter((m) => m.type === 'output' && m.sessionId === sessionId).map((m) => m.data).join('');

  const countOutput = (sessionId, substr) => {
    const text = outputText(sessionId);
    let n = 0, i = 0;
    while ((i = text.indexOf(substr, i)) !== -1) { n++; i += substr.length; }
    return n;
  };

  // Number of distinct `output` MESSAGES (frames) for a session containing substr.
  // This is the correct "replayed once" semantic: attach sends the whole buffer as
  // one frame, so a marker present in the buffer yields exactly one matching frame.
  const countOutputMessages = (sessionId, substr) =>
    messages.filter((m) => m.type === 'output' && m.sessionId === sessionId
      && typeof m.data === 'string' && m.data.includes(substr)).length;

  const api = {
    ws,
    messages,
    open: () => new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); }),
    send: (obj) => ws.send(JSON.stringify(obj)),
    outputText,
    countOutput,
    countOutputMessages,
    // Resolve when some message satisfies pred(msg). Checks already-received first.
    waitFor: (pred, timeout = 8000) => new Promise((resolve, reject) => {
      const hit = messages.find(pred);
      if (hit) return resolve(hit);
      const timer = setTimeout(() => { listeners.delete(fn); reject(new Error('waitFor timeout')); }, timeout);
      const fn = (msg) => { if (pred(msg)) { clearTimeout(timer); listeners.delete(fn); resolve(msg); } };
      listeners.add(fn);
    }),
    // Resolve when accumulated output for sessionId contains substr.
    waitForOutput: (sessionId, substr, timeout = 8000) => new Promise((resolve, reject) => {
      if (outputText(sessionId).includes(substr)) return resolve(outputText(sessionId));
      const timer = setTimeout(() => {
        listeners.delete(fn);
        reject(new Error(`waitForOutput timeout for ${JSON.stringify(substr)}; got ${JSON.stringify(outputText(sessionId))}`));
      }, timeout);
      const fn = () => { if (outputText(sessionId).includes(substr)) { clearTimeout(timer); listeners.delete(fn); resolve(outputText(sessionId)); } };
      listeners.add(fn);
    }),
    close: () => new Promise((res) => { ws.once('close', res); ws.close(); }),
  };
  return api;
}

// Small sleep used sparingly to let async PTY echo settle before a negative assertion.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = { connect, sleep };

import type { WebSocketServer, WebSocket, RawData } from 'ws';
import type { Deps } from './types';
import { allSockets } from './broadcast';

export function attachWebSocket(wss: WebSocketServer, deps: Deps): void {
  wss.on('connection', (ws: WebSocket) => {
    const attached = new Set<string>(); // session ids this socket joined, for cleanup
    allSockets.add(ws);                 // for broadcastAll (artifact announcements, §Module 3)

    ws.on('message', (raw: RawData) => {
      let msg: any;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      const session = msg.sessionId && deps.sessions.get(msg.sessionId);
      if (!session) return;

      if (msg.type === 'attach') {
        // Join the session and replay retained scrollback ONCE. After this, live
        // output arrives via the PTY's onData broadcast for the life of this socket.
        // Switching sessions in the browser is pure show/hide — no re-attach — so
        // the buffer is never replayed twice into the same terminal.
        session.clients.add(ws);
        attached.add(session.id);
        if (session.buffer) {
          ws.send(JSON.stringify({ type: 'output', sessionId: session.id, data: session.buffer }));
        }
      } else if (msg.type === 'resume') {
        // Reconnection: re-subscribe to live output with NO buffer replay — the
        // client already holds scrollback in its live Terminal instance. This is the
        // only behavioral difference from attach (avoids the double-replay).
        session.clients.add(ws);
        attached.add(session.id);
      } else if (msg.type === 'input') {
        // Raw keystrokes only bump lastActivity — they do NOT change status. Under the
        // six-state model (§2a) `working` is entered ONLY by the UserPromptSubmit hook
        // (/prompt), and idle→working / new→working happen on that submit, not on a
        // keypress. So we never derive status from terminal input here.
        session.lastActivity = Date.now();
        session.pty.write(msg.data);
      } else if (msg.type === 'resize') {
        session.pty.resize(msg.cols, msg.rows);
      } else if (msg.type === 'detach') {
        session.clients.delete(ws);
        attached.delete(session.id);
      }
    });

    // Tab closed or reloaded: detach this socket but DO NOT kill the PTYs — that's
    // the core change from the single-session version; sessions keep running.
    ws.on('close', () => {
      allSockets.delete(ws);
      for (const id of attached) {
        const s = deps.sessions.get(id);
        if (s) s.clients.delete(ws);
      }
    });
  });
}

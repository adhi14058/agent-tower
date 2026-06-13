import type { WebSocket } from 'ws';
import type { Session, ServerMessage } from './types';

export function broadcast(session: Session, msg: ServerMessage): void {
  const payload = JSON.stringify(msg);
  for (const ws of session.clients) {
    if (ws.readyState === ws.OPEN) ws.send(payload);
  }
}

// Broadcast to EVERY connected socket regardless of which session it attached to.
// Used for artifact announcements: the Artifacts tab may be open (showing a session's
// artifacts) without that session's PTY being attached to this socket, so addressing
// only `session.clients` would miss it. Sockets register here on connect.
export const allSockets = new Set<WebSocket>();
export function broadcastAll(msg: ServerMessage): void {
  const payload = JSON.stringify(msg);
  for (const ws of allSockets) {
    if (ws.readyState === ws.OPEN) ws.send(payload);
  }
}

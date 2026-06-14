// The single multiplexed WebSocket for the whole page (invariant: one socket per
// page, every message sessionId-tagged). This is a MODULE-LEVEL SINGLETON: the
// hook subscribes to it, it never creates a per-component socket. Consumers use
// `onMessage(type, handler)` (P3 A6) — there is NO subscribe(cb).
//
// Reconnection contract: on close, reconnect with backoff and, on re-open, emit
// `resume` (NOT `attach`) for every session that was already attached this page —
// the client already holds scrollback in its live Terminal instances, so a second
// `attach` would double-replay the buffer. First-ever attach per session per
// page-load still uses `attach`.
import { useEffect, useState } from 'react';
import type {
  ClientMessage,
  ConnectionStatus,
  ServerMessage,
  ServerMessageType,
  ServerMessageOf,
} from '../types';

const WS_URL = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`;

// --- module-level singleton state ------------------------------------------
let ws: WebSocket | null = null;
let wsReady = false;
const pendingSend: ClientMessage[] = [];            // raw objects queued until the socket opens
const attachedSessions = new Set<string>();         // sessions attached at least once this page
type AnyHandler = (msg: ServerMessage) => void;
const typeHandlers = new Map<ServerMessageType, Set<AnyHandler>>(); // type -> Set<handler>
const statusListeners = new Set<(s: ConnectionStatus) => void>();  // connection-status changes
let connectionStatus: ConnectionStatus = 'connecting';
let reconnectDelay = 250;                            // backoff, capped
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

// Test seam: record every outbound message type and expose a forced-drop hook so
// the browser e2e can simulate a socket drop without restarting the server (the
// PTY must outlive the socket). Harmless in production.
const sentLog: string[] = [];

function setStatus(next: ConnectionStatus): void {
  if (connectionStatus === next) return;
  connectionStatus = next;
  for (const fn of [...statusListeners]) fn(next);
}

function rawSend(obj: ClientMessage): void {
  sentLog.push(obj.type);
  if (typeof window !== 'undefined') window.__towerSent = sentLog;
  ws!.send(JSON.stringify(obj));
}

function flushPending(): void {
  while (pendingSend.length) rawSend(pendingSend.shift()!);
}

function connect(): void {
  ws = new WebSocket(WS_URL);
  if (typeof window !== 'undefined') {
    window.__towerWS = ws;
    // Test seam: force a socket drop so the e2e can assert resume-on-reopen.
    window.__towerDropWS = () => { try { ws?.close(); } catch { /* ignore */ } };
  }

  ws.onopen = () => {
    wsReady = true;
    reconnectDelay = 250;
    // Reconnection: re-subscribe to live output for already-attached sessions via
    // `resume` (no buffer replay). On the very first connect this set is empty.
    for (const id of attachedSessions) rawSend({ type: 'resume', sessionId: id });
    flushPending();
    setStatus('live');
  };

  ws.onmessage = (e: MessageEvent) => {
    let msg: ServerMessage;
    try { msg = JSON.parse(e.data as string); } catch { return; }
    const set = typeHandlers.get(msg.type);
    if (set) for (const fn of [...set]) fn(msg);
  };

  ws.onclose = () => {
    wsReady = false;
    setStatus('reconnecting');
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => {
      reconnectDelay = Math.min(reconnectDelay * 2, 4000);
      connect();
    }, reconnectDelay);
  };

  ws.onerror = () => { /* onclose handles the retry */ };
}

function ensureConnected(): void {
  if (!ws) connect();
}

// Send a raw message (queued until the socket is open). Public API.
function send(obj: ClientMessage): void {
  ensureConnected();
  if (wsReady && ws && ws.readyState === WebSocket.OPEN) rawSend(obj);
  else pendingSend.push(obj);
}

// First-ever attach per session per page-load. Idempotent: a session is only
// attached once; subsequent reconnects use `resume` automatically (onopen above).
function attach(sessionId: string): void {
  ensureConnected();
  if (attachedSessions.has(sessionId)) return;
  attachedSessions.add(sessionId);
  send({ type: 'attach', sessionId });
}

// Register a handler for a server→client message type. Returns an unsubscribe fn.
function onMessage<T extends ServerMessageType>(
  type: T,
  handler: (msg: ServerMessageOf<T>) => void,
): () => void {
  let set = typeHandlers.get(type);
  if (!set) { set = new Set(); typeHandlers.set(type, set); }
  const wrapped = handler as AnyHandler;
  set.add(wrapped);
  return () => { set!.delete(wrapped); };
}

export interface TowerSocket {
  send: typeof send;
  attach: typeof attach;
  onMessage: typeof onMessage;
}

// React hook: exposes the singleton API + a live connection-status signal so
// components (e.g. the Disconnected state, the live/reconnecting pill) re-render
// on connect/drop. It does NOT create a socket per mount.
export function useTowerSocket(): TowerSocket & { status: ConnectionStatus } {
  const [status, setStatusState] = useState<ConnectionStatus>(connectionStatus);

  useEffect(() => {
    ensureConnected();
    setStatusState(connectionStatus);
    const fn = (s: ConnectionStatus) => setStatusState(s);
    statusListeners.add(fn);
    return () => { statusListeners.delete(fn); };
  }, []);

  return { send, attach, onMessage, status };
}

// Direct (non-hook) access for module consumers that aren't components.
export const towerSocket: TowerSocket & { ensureConnected: typeof ensureConnected } = {
  send, attach, onMessage, ensureConnected,
};

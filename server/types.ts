// Shared wire types: server registry shapes + the WebSocket protocol.
// SessionSummary, SessionStatus, NameSource, and the ServerMessage union are
// copied VERBATIM from web/src/types.ts so the client and server share one contract.

// --- REST: a session as returned by summarize() (server.js) ------------------
export type SessionStatus = 'working' | 'active' | 'idle' | 'needs-you' | 'exited' | 'stopped';
export type NameSource = 'default' | 'auto' | 'manual';

export interface SessionSummary {
  id: string;
  projectPath: string;
  projectName: string;
  label: string;
  project: string;
  feature: string;
  session: string; // === id
  name: string;
  name_source: NameSource;
  status: SessionStatus;
  cost: unknown | null;
  cwd: string;
  transcriptId: string | null;
  cmd: string;
  tags: string[];
  running: boolean;
  // Plan 2 running-log memory (surfaced by summarize()).
  pendingMemory?: boolean;
  pendingCount?: number;
  // Feature-board enrichment (spec §7.1): last PTY activity ms (null when dormant) +
  // a one-line plain-text snippet of the last buffer line ('' when dormant).
  lastActive?: number | null;
  snippet?: string;
  // v6 §2e: a sticky manual status override that wins over the soft derivation
  // (new/needs-you/idle) but not the hard objective states; cleared by UserPromptSubmit/PTY exit.
  statusOverride?: SessionStatus | null;
  // v6 §5c: starred sessions float to a ★ cluster atop the session column.
  starred?: boolean;
  // v6 §4e: localhost ports detected in this session's output (durable; re-offered on reload).
  livePorts?: number[];
}

// --- Ops (Plan 4) ------------------------------------------------------------
export type OpState = 'queued' | 'running' | 'done' | 'failed' | 'needs-you';

export interface OpLogLine {
  at: number;
  line: string;
}

export interface OpRecord {
  id: string;
  name: string;
  args: Record<string, unknown>;
  triggeredBy: string;
  // v6 §7c: human-readable trigger explanation (e.g. "scope `<key>` exceeded N live notes").
  reason?: string | null;
  scopeKeys: string[];
  state: OpState;
  retries: number;
  sessionId: string | null;
  error: string | null;
  createdAt: number;
  startedAt: number | null;
  endedAt: number | null;
  log: OpLogLine[];
}

// --- Memory & vault (Plan 2) -------------------------------------------------
export type MemoryScope = 'session' | 'feature' | 'project' | 'preferences';

// --- WebSocket protocol (one socket per page, sessionId-tagged) --------------
// server -> client
export interface OutputMessage { type: 'output'; sessionId: string; data: string }
export interface ExitMessage { type: 'exit'; sessionId: string }
export interface RenamedMessage { type: 'renamed'; sessionId: string; name: string; name_source: NameSource }
export interface StatusMessage { type: 'status'; sessionId: string; status: SessionStatus }
export interface TreeMessage { type: 'tree'; sessionId: string }
// Plan 2: a memory note was written / a digest rebuilt for a session+scope.
export interface MemoryMessage {
  type: 'memory';
  sessionId: string;
  scope: MemoryScope;
  notePath: string;
}
// Plan 3: an artifact was registered for a session (skill curl or PostToolUse hook).
// The Artifacts tab auto-opens it when sessionId matches the open session.
export interface ArtifactMessage {
  type: 'artifact';
  sessionId: string;
  project: string;
  feature: string;
  slug: string;
  title: string;
  entry: string;
  // The artifact's render-type (html|md|json|svg|image). Named `artifactType` (not
  // `type`) so it doesn't collide with the message discriminator (Plan 4 §1.3).
  artifactType: string;
}
// Plan 4: an op's state changed. Rides the multiplexed socket via broadcastAll
// (server.js), so it is NOT sessionId-tagged at the top level — the op record is
// nested under `op` (the watch-terminal reads op.sessionId).
export interface OpMessage {
  type: 'op';
  op: OpRecord;
}
// Live-server (Artifacts v2): the PTY sniffer detected a localhost server. One frame per
// port per session; NOT replayed on attach (live-only). The client turns it into a chip.
export interface PortDetectedMessage {
  type: 'port-detected';
  sessionId: string;
  port: number;
  url: string;
}
// Theme 2c (command system): an MCP open_picker call broadcasts this frame to all
// sockets so the browser opens the matching overlay.
export interface OpenPickerMessage {
  type: 'open_picker';
  kind: 'artifact' | 'gallery' | 'vault';
  sessionId: string | null;
}

export type ServerMessage =
  | OutputMessage
  | ExitMessage
  | RenamedMessage
  | StatusMessage
  | TreeMessage
  | MemoryMessage
  | ArtifactMessage
  | OpMessage
  | PortDetectedMessage
  | OpenPickerMessage;

// --- Server registry: the Session object -------------------------------------
// Mirrors the object literal built inside spawnSession (server.js ~lines 238-259)
// plus dynamic fields set elsewhere in the session lifecycle.
export interface Session {
  id: string;
  projectPath: string;
  projectName: string;
  label: string;
  pty: import('node-pty').IPty;
  buffer: string;
  clients: Set<import('ws').WebSocket>;
  project: string;
  feature: string;
  session: string; // === id
  cwd: string;
  status: SessionStatus;
  cost: any;
  meta: any;
  transcriptId: string | null;
  cmd: string;
  reserved: boolean;
  lastActivity: number;
  // Set to true when a session is replaced (restart) so the old PTY's onExit
  // doesn't delete the freshly-respawned session or emit a spurious 'exit'.
  _replaced?: boolean;
  // Watcher on .claude/settings.json for auto-tracking added dirs.
  _settingsWatcher?: { close(): void };
  // Live-server sniffer: localhost ports already detected (one chip per port per session).
  _seenPorts?: Set<number>;
}

// --- spawnSession argument shape ---------------------------------------------
export interface SpawnInput {
  path: string;
  project?: string;
  name?: string;
  feature?: string;
  id?: string;
  cmd?: string;
  meta?: any;
  env?: Record<string, string>;
}

// --- Dependency-injection context threaded to routers/ws ---------------------
export interface Deps {
  sessions: Map<string, Session>;
  transcripts: Map<string, string>;
  spawnSession: (project: SpawnInput) => Session;
  summarize: (s: Session) => SessionSummary;
  setStatus: (s: Session, next: SessionStatus) => void;
  broadcast: (s: Session, msg: ServerMessage) => void;
  broadcastAll: (msg: ServerMessage) => void;
  orchestrator: any; // lib/ops Orchestrator (JS, typed any under allowJs)
}

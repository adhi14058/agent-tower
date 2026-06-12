// Shared types for the control-tower frontend. The server is the source of truth
// (server.js / lib/*), so these mirror its shapes verbatim — see summarize() and
// the WS protocol in server.js.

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
}

// A project as returned by GET /api/projects (lib/projects.js listProjects()).
export interface ProjectSummary {
  name: string;
  path: string;
  cmd?: string;
}

// --- Memory & vault (Plan 2) -------------------------------------------------
// The layered memory model: broad-on-top precedence preferences→project→feature→session.
export type MemoryScope = 'session' | 'feature' | 'project' | 'preferences';

// A note as returned by GET /api/memory/:scope (recall).
export interface MemoryNote {
  path: string;
  title: string;
  summary: string;
  snippet: string;
  score: number;
  superseded: boolean;
  created: string | null;
}

export interface RecallResult {
  scope: MemoryScope;
  notes: MemoryNote[];
  truncated: boolean;
}

// A vault directory listing entry (GET /api/vault/<dir>).
export interface VaultEntry {
  name: string;
  type: 'file' | 'dir';
}

// --- Ops (Plan 4) ------------------------------------------------------------
// An op as returned by GET /api/ops ({running,queue,recent}) and by the WS
// {type:'op', op} frame. Mirrors the orchestrator's _public() projection
// (lib/ops/orchestrator.js) VERBATIM — note state (not status), scopeKeys (an
// array, not a bare scope), and log (an array of {at,line}, not "logs").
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

// GET /api/ops grouped view (orchestrator.list()).
export interface OpsList {
  running: OpRecord[];
  queue: OpRecord[];
  recent: OpRecord[];
}

// --- Artifacts (Plan 3) ------------------------------------------------------
// One artifact record as returned by GET /api/artifacts?session=<id>.
export interface Artifact {
  slug: string;
  title: string;
  entry: string;
  project: string | null;
  feature: string | null;
  session: string;
}

// --- WebSocket protocol (one socket per page, sessionId-tagged) --------------
// client -> server
export type ClientMessage =
  | { type: 'attach'; sessionId: string }
  | { type: 'resume'; sessionId: string }
  | { type: 'input'; sessionId: string; data: string }
  | { type: 'resize'; sessionId: string; cols: number; rows: number }
  | { type: 'detach'; sessionId: string };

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
}
// Plan 4: an op's state changed. Rides the multiplexed socket via broadcastAll
// (server.js), so it is NOT sessionId-tagged at the top level — the op record is
// nested under `op` (the watch-terminal reads op.sessionId).
export interface OpMessage {
  type: 'op';
  op: OpRecord;
}

export type ServerMessage =
  | OutputMessage
  | ExitMessage
  | RenamedMessage
  | StatusMessage
  | TreeMessage
  | MemoryMessage
  | ArtifactMessage
  | OpMessage;

export type ServerMessageType = ServerMessage['type'];

// Map a server message type literal to its concrete message shape, so
// onMessage('output', h) hands the handler an OutputMessage (not a union).
export type ServerMessageOf<T extends ServerMessageType> = Extract<ServerMessage, { type: T }>;

// Connection status surfaced by useFleetSocket.
export type ConnectionStatus = 'connecting' | 'live' | 'reconnecting';

// --- Tabbed panel registry (P3 A7) -------------------------------------------
export type TabKey = 'artifacts' | 'notes' | 'diff' | 'cost' | 'files' | 'memory';

// A sibling-supplied tab body. Stub tabs have Component: null.
export type TabComponent = React.ComponentType<{ session: SessionSummary }>;

export interface TabEntry {
  key: TabKey;
  label: string;
  Component: TabComponent | null;
}

// --- Module 5: memory graph (GET /api/graph) ---------------------------------
// The server normalizes graphify-out/graph.json (or the live manifest fallback)
// into this canonical shape (lib/graph.js normalize()). Labels are RAW — the UI
// MUST escape them at render (never dangerouslySetInnerHTML; React text nodes and
// Cytoscape canvas labels are both safe).
export interface GraphNode {
  id: string;
  label: string;
  community: number | string | null;
  isGod: boolean;
  superseded: boolean;
  supersededBy: string | null;
  type: string | null;
  source_location: string | null;
}
export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  confidence: number | null;
  relation: string | null;
}
export type GraphSource = 'graphify' | 'live' | 'empty';
export interface GraphResponse {
  source: GraphSource;
  nodes: GraphNode[];
  edges: GraphEdge[];
  cost: unknown | null;
  asOf: number | null;
  stale: boolean;
}

// --- Module 5: conflicts (GET /api/conflicts) --------------------------------
// A bare array; `scope` is a slash string (e.g. 'api/Auth' | 'preferences').
export interface Conflict {
  id: string;
  scope: string;
  winner: string;
  loser: string;
  winnerTitle: string;
  loserTitle: string;
  winnerCreated: string | null;
  loserCreated: string | null;
  resolved: boolean;
}
export type ConflictChoice = 'keep-winner' | 'keep-loser' | 'write-your-own' | 'reconcile';

// --- Module 5: proposed preferences (GET /api/preferences/proposed) ----------
// The route returns { proposed: ProposedPreference[] }.
export interface ProposedPreference {
  id: string;
  path: string;
  text: string;
  created: string | null;
}

// --- Module 5: inbox (GET /api/inbox) ----------------------------------------
export type InboxKind = 'session' | 'op' | 'conflict' | 'preference';
export interface InboxJumpTo {
  kind: InboxKind;
  id: string;
  route: string;
}
export interface InboxItem {
  kind: InboxKind;
  id: string;
  title: string;
  project: string | null;
  feature: string | null;
  since: number;
  href: string;
  jumpTo: InboxJumpTo;
  retryable: boolean;
  opName?: string;
  error?: string | null;
}
export interface InboxResponse {
  items: InboxItem[];
  count: number;
}

// --- Module 5: per-session diff (GET /api/sessions/:id/diff) ------------------
export type GitFileStatus = string;
export interface DiffFile {
  path: string;
  status?: GitFileStatus;
  index?: string;
  worktree?: string;
  staged: boolean;
  untracked: boolean;
}
export interface DiffBlock {
  text: string;
  files?: string[];
  truncated?: boolean;
}
export interface DiffResponse {
  isRepo: boolean;
  branch?: string;
  files?: DiffFile[];
  staged?: DiffBlock;
  unstaged?: DiffBlock;
}
export interface CommitResult {
  ok: boolean;
  sha?: string;
  shortSha?: string;
  summary?: string;
  error?: string;
}

// --- Module 5: per-session cost (GET /api/sessions/:id/cost) ------------------
export interface CostUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}
export interface CostPrice {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}
export type CostResponse =
  | { available: true; model: string; usage: CostUsage; price?: CostPrice; costUsd: number }
  | { available: false; reason: string; usage?: Partial<CostUsage> };

// --- Global navigation views -------------------------------------------------
export type GlobalViewKey = 'home' | 'memory' | 'vault' | 'ops' | 'inbox' | 'projects';

export type AppView =
  | { kind: 'global'; key: GlobalViewKey }
  | { kind: 'project'; path: string };

// --- Test seams (the browser e2e reads these off window) ---------------------
declare global {
  interface Window {
    __fleetSent?: string[];
    __fleetWS?: WebSocket;
    __fleetDropWS?: () => void;
    // Plan 2 vault editor seam: the live Toast UI Editor instance for the open note,
    // so the e2e can set markdown deterministically without driving the WYSIWYG.
    __vaultEditor?: { setMarkdown: (md: string) => void; getMarkdown: () => string };
    // Plan 5 memory-graph seams: the live Cytoscape instance + a layout-settled flag
    // the e2e waits on (a real condition, not a sleep). __pwned would only become
    // defined if a malicious node label executed — it must stay undefined (no XSS).
    __cy?: unknown;
    __graphReady?: boolean;
    __pwned?: unknown;
  }
}

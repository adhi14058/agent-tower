// Shared types for the control-tower frontend. The server is the source of truth
// (server.js / lib/*), so these mirror its shapes verbatim — see summarize() and
// the WS protocol in server.js.

// --- REST: a session as returned by summarize() (server.js) ------------------
export type SessionStatus = 'error' | 'inactive' | 'new' | 'working' | 'needs-you' | 'idle';
export type NameSource = 'default' | 'auto' | 'manual';

// NOTE (flat-vault v4): `feature` is now a **fid** (feature id) and `project` is a
// **pseg** (project segment) — NOT display names. Render names by resolving the fid
// against the Feature list and the pseg against the project list; never show these raw.
export interface SessionSummary {
  id: string;
  projectPath: string;
  projectName: string;
  label: string;
  project: string;   // pseg
  feature: string;   // fid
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
  // True for the pooled `internal` ops sessions (summarize() returns it). The public
  // /api/sessions feed strips reserved sessions, but callers filter on it defensively.
  reserved?: boolean;
  // Plan 2 running-log memory (surfaced by summarize()): peer deltas waiting to be
  // injected into this session's NEXT prompt turn.
  pendingMemory?: boolean;
  pendingCount?: number;
  // Feature-board enrichment (spec §7.1): ms timestamp of the last PTY activity (null
  // for dormant rows) + a one-line plain-text snippet of the session's last buffer line
  // ('' for dormant rows — no live buffer).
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

// A feature as returned by GET /api/features (flat-vault §0.2 + the feature builder).
// A feature spans projects: `projects` is an array of pseg values it touches.
export interface Feature {
  id: string;             // fid
  name: string;           // display name
  slug: string;
  projects: string[];     // psegs this feature touches
  pinnedProjects: string[];
  nextIndex: number;
  created: number;
  sessionIds: string[];
  status: SessionStatus;  // rollup of its sessions
  // v6 §9b: an archived feature leaves the active rail; sessions stay attached.
  archived?: boolean;
  archivedAt?: number | null;
}

// A project as returned by GET /api/projects (lib/projects.js listProjects()).
export interface ProjectSummary {
  name: string;
  path: string;
  cmd?: string;
  pseg?: string;   // the project segment (server-resolved, honors collision suffixing)
  isGit?: boolean;
}

// A raw transcript candidate for adoption (GET /api/projects/:pseg/transcripts, §20b).
export interface TranscriptCandidate {
  transcriptId: string;   // absolute path to the .jsonl
  firstPrompt: string;    // first ~120 chars of the first user message
  mtime: number;
  alreadyTower: boolean;  // already adopted into a Tower session
}

// The import inbox accordion (GET /api/transcripts/groups): one un-imported project group.
export interface TranscriptGroup {
  dir: string;          // encoded ~/.claude/projects folder name (opaque group id for the lazy fetch)
  projectPath: string;  // the true project cwd
  projectName: string;  // basename(cwd)
  count: number;        // total .jsonl in the folder
  unimported: number;   // not yet a Tower session (always > 0 — fully-imported groups are omitted)
  latestMtime: number;
}

// A lazily-fetched import row (GET /api/transcripts?dir=) — already-imported rows are filtered out.
export interface ImportRow {
  transcriptId: string; // absolute path to the .jsonl
  firstPrompt: string;
  mtime: number;
}

// --- Memory & vault (Plan 2) -------------------------------------------------
// The layered memory model: broad-on-top precedence preferences→project→feature.
// (The session scope was removed in the flat-vault redesign — memory lives at the
// feature layer, not per-session.)
export type MemoryScope = 'feature' | 'project' | 'preferences';

// A note as returned by GET /api/memory/:scope (recall) AND /api/memory/:scope/log.
// The flat vault keys notes by `id` (filename without .md); there is no `path`.
export interface MemoryNote {
  id: string;
  title: string;
  summary: string;
  createdBy: string | null;
  created: string | null;
  sessionId: string | null;  // which session contributed the note (running-log tag)
  superseded: boolean;
}

// GET /api/memory/:scope (recall — scored/ranked).
export interface RecallResult {
  scope: MemoryScope;
  key: string;
  notes: MemoryNote[];
  truncated: boolean;
}

// GET /api/memory/:scope/log?key= (chronological running log; newest-first).
export interface MemoryLogResult {
  scope: MemoryScope;
  key: string;
  notes: MemoryNote[];
  archivedCount: number;
}

// A vault directory listing entry (GET /api/vault/<dir>).
export interface VaultEntry {
  name: string;
  type: 'file' | 'dir';
  // Optional explicit vault-rel path. The Archived scope aggregates entries from TWO roots
  // (archived/<fid> features + sessions/<id> archived sessions), so a session row carries its
  // real `sessions/<id>` path here rather than being derived from the scope's single root.
  rel?: string;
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

// GET /api/ops grouped view (orchestrator.list()).
export interface OpsList {
  running: OpRecord[];
  queue: OpRecord[];
  recent: OpRecord[];
}

// --- Artifacts (Plan 3 + Plan 4) ---------------------------------------------
// One artifact record. The per-session list (GET /api/artifacts?session=<id>) and the
// gallery feed (GET /api/artifacts) return the same shape; the gallery adds tags + the
// resolved project/feature, both carry entry/type/thumb/created (Plan 4 §1.4).
export type ArtifactType = 'html' | 'md' | 'json' | 'svg' | 'image' | 'url';
export interface Artifact {
  id: string;                 // first-class artifact id (v2)
  slug: string;
  title: string;
  entry: string | null;       // null for type:'url' (meta-only)
  createdBy: string;          // session that produced it
  refs?: string[];            // sessions referencing it (incl. createdBy)
  features?: string[];
  project: string | null;
  feature: string | null;
  session: string;            // == createdBy (back-compat alias; prefer createdBy)
  key?: string;
  type?: ArtifactType;
  thumb?: string | null;
  created?: number;
  tags?: string[];
  // live-server (Theme-1 live-server plan):
  url?: string;
  port?: number;
  live?: boolean;
  // sharing (Theme-1 sharing plan) — present only on the per-session list response:
  borrowed?: boolean;
  createdByName?: string;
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
// The WRITER receives `notePath`; PEERS receiving a queued delta receive `pending:true`
// (so a peer's tree row / Memory tab flips its pending-injection indicator live).
export interface MemoryMessage {
  type: 'memory';
  sessionId: string;
  scope: MemoryScope;
  notePath?: string;
  pending?: true;
}
// Plan 3: an artifact was registered for a session (skill curl or PostToolUse hook).
// The Artifacts tab auto-opens it when sessionId matches the open session.
export interface ArtifactMessage {
  type: 'artifact';
  sessionId: string;
  id: string;
  project: string;
  feature: string;
  slug: string;
  title: string;
  entry: string;
  // The artifact's render-type — named `artifactType` to avoid colliding with the
  // message discriminator `type` (Plan 4 §1.3).
  artifactType: ArtifactType;
}
// Plan 4: an op's state changed. Rides the multiplexed socket via broadcastAll
// (server.js), so it is NOT sessionId-tagged at the top level — the op record is
// nested under `op` (the watch-terminal reads op.sessionId).
export interface OpMessage {
  type: 'op';
  op: OpRecord;
}
// Live-server (Artifacts v2): the PTY sniffer detected a localhost server. One frame per
// port per session; live-only (not replayed on attach). Drives the terminal chip.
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

export type ServerMessageType = ServerMessage['type'];

// Map a server message type literal to its concrete message shape, so
// onMessage('output', h) hands the handler an OutputMessage (not a union).
export type ServerMessageOf<T extends ServerMessageType> = Extract<ServerMessage, { type: T }>;

// Connection status surfaced by useTowerSocket.
export type ConnectionStatus = 'connecting' | 'live' | 'reconnecting';

// --- Tabbed panel registry (P3 A7) -------------------------------------------
// Per-session panel is Artifacts·Notes·Memory only (spec §10.1). Diff moved to the
// session ⋯ menu, Cost to Home/Projects, Files to the Vault page — their components
// are retained in the tree, just unmounted from the panel.
export type TabKey = 'artifacts' | 'notes' | 'memory';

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
// TopBar pills: home · projects · gallery · memory · vault · ops. The 'inbox' is the
// utilities-cluster pill (a drawer, not an overlay); 'settings' is the gear; 'archived'
// is the v6 §9b Archived view (a hidden-but-routable slot pre-wired here, POPULATED BY
// P14 — reached via the top-bar overflow / a Projects-Features filter).
export type GlobalViewKey =
  | 'home' | 'projects' | 'gallery' | 'memory' | 'vault' | 'ops' | 'import' | 'inbox' | 'settings' | 'archived';

// Feature-first views: a feature (the working shell scoped to a fid), a project
// (the Projects master-detail with a pseg pre-selected), or a global page.
export type AppView =
  | { kind: 'global'; key: GlobalViewKey }
  | { kind: 'feature'; fid: string }
  | { kind: 'project'; pseg: string };

// v6 §5a/§13 — the right-panel SCOPE (pre-wired by P11, CONTENT filled by P13). When a
// feature/board is selected the panel shows feature-scoped Artifacts/Notes/Memory; when a
// session is selected it shows session-scoped. This is the cross-plan contract P13 must
// match: P13 adds `scope?: PanelScope` to `TabbedPanelProps` and consumes it; App derives
// it as `panelScope` from the selection model and stamps it on the panel region today.
export type PanelScope =
  | { kind: 'feature'; fid: string }
  | { kind: 'session'; id: string };

// v6 §8d/§8e — the universal vault file viewer's props (frozen contract between the
// vault shell P8 and the viewer implementation P9). `relPath` is vault-root-relative.
export interface VaultFileViewerProps {
  relPath: string | null;           // selected file (null → empty state)
  /** Resolve a [[wikilink]] target to a vault-rel path and open it. */
  onLink?: (target: string) => void;
  /** Notify the shell that the file was saved (so it can refresh listings). */
  onSaved?: (relPath: string) => void;
}

// v6 §4d — the shared artifact card (thumbnail tile, degrades to a type-badge card),
// reused on the projects page, feature board, gallery, and session panel.
export interface ArtifactCardProps {
  artifact: Artifact;
  onOpen?: (artifact: Artifact) => void;        // open inline / in the drawer
  onOpenInMain?: (artifact: Artifact) => void;  // open-in-main overlay
  selected?: boolean;
}

// --- Test seams (the browser e2e reads these off window) ---------------------
declare global {
  interface Window {
    __towerSent?: string[];
    __towerWS?: WebSocket;
    __towerDropWS?: () => void;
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

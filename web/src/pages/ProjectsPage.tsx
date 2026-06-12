// The full-page Projects grid (global view 'projects'): a card per project with
// session count + a status rollup, "Open" and "+ new session" actions.
import type { ProjectSummary, SessionSummary } from '../types';

const STATUS_RANK: Record<string, number> = { 'needs-you': 4, working: 3, active: 2, idle: 1, exited: 0 };
const STATUS_COLOR: Record<string, string> = {
  'needs-you': 'var(--warn)', working: 'var(--warn)', active: 'var(--ok)', idle: 'var(--text-3)', exited: 'var(--err)',
};
function rollup(ss: SessionSummary[]): string {
  let best = 'idle', rank = -1;
  for (const s of ss) { const r = STATUS_RANK[s.status] ?? -1; if (r > rank) { rank = r; best = s.status; } }
  return ss.length ? best : 'idle';
}

interface Props {
  projects: ProjectSummary[];
  sessions: SessionSummary[];
  onOpen: (p: ProjectSummary) => void;
  onNewSession: (p: ProjectSummary) => void;
}

export default function ProjectsPage({ projects, sessions, onOpen, onNewSession }: Props) {
  return (
    <div className="h-full w-full overflow-auto bg-bg-0 p-6 font-mono" data-testid="projects-page">
      <h1 className="text-text-1 text-sm mb-4"># projects</h1>
      {projects.length === 0 && <div className="text-text-3 text-xs">no projects yet — use + on the rail to add one.</div>}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3">
        {projects.map((p) => {
          const ss = sessions.filter((s) => s.projectPath === p.path);
          const status = rollup(ss);
          return (
            <div key={p.path} data-testid={`project-card-${p.path}`}
              className="rounded-sm border border-border-2 bg-bg-1 p-3 flex flex-col gap-2 hover:border-accent transition-colors">
              <div className="flex items-center gap-2">
                <span className="inline-block w-2 h-2 rounded-full shrink-0" style={{ background: STATUS_COLOR[status] }} />
                <span className="text-text-1 text-sm truncate" title={p.path}>{p.name}</span>
              </div>
              <div className="text-text-3 text-[11px] truncate" title={p.path}>{p.path}</div>
              <div className="text-text-2 text-[11px]">{ss.length} session{ss.length === 1 ? '' : 's'}</div>
              <div className="mt-1 flex gap-2">
                <button type="button" data-testid={`project-open-${p.path}`} onClick={() => onOpen(p)}
                  className="px-2 py-1 rounded-sm border border-border-2 text-text-1 text-xs hover:border-accent transition-colors">Open</button>
                <button type="button" data-testid={`project-new-${p.path}`} onClick={() => onNewSession(p)}
                  className="px-2 py-1 rounded-sm border border-border-2 text-text-2 text-xs hover:border-accent transition-colors">+ new session</button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

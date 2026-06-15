// The "+ project" multi-select modal (spec §5). Sets a feature's whole ACTIVE project set:
// check/uncheck configured projects, or "Link new project" (folder chooser). At least one is
// required (UI gate). Save → PUT /api/features/:fid/projects, which propagates add-dir to every
// session and turns a removed-but-still-has-sessions project into a derived "disabled" lane.
import { useMemo, useState } from 'react';
import Modal from './Modal';
import FolderChooser from './FolderChooser';
import { setFeatureProjects } from '../lib/api';
import type { Feature, ProjectSummary, SessionSummary } from '../types';

interface LinkedProject { name: string; path: string; isGit?: boolean; pseg?: string }

export default function ProjectsModal({
  feature, projects, sessions, onClose, onSaved,
}: {
  feature: Feature;
  projects: ProjectSummary[];
  sessions: SessionSummary[];
  onClose: () => void;
  onSaved: () => void;
}) {
  // Just-linked projects (the modal's `projects` prop only refreshes after onSaved); merge them
  // in so a freshly-linked project appears immediately, pre-checked.
  const [extra, setExtra] = useState<LinkedProject[]>([]);
  const [chooserOpen, setChooserOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The full project list (configured ∪ just-linked), de-duped by pseg.
  const all = useMemo(() => {
    const byPseg = new Map<string, { pseg: string; name: string; path: string }>();
    for (const p of projects) { const pseg = p.pseg || p.path; if (!byPseg.has(pseg)) byPseg.set(pseg, { pseg, name: p.name, path: p.path }); }
    for (const p of extra) { const pseg = p.pseg || p.path; if (!byPseg.has(pseg)) byPseg.set(pseg, { pseg, name: p.name, path: p.path }); }
    return [...byPseg.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [projects, extra]);

  const [selected, setSelected] = useState<Set<string>>(() => new Set(feature.projects ?? []));

  const countFor = (pseg: string) => sessions.filter((s) => s.project === pseg && s.feature === feature.id).length;
  const toggle = (pseg: string) => setSelected((prev) => { const n = new Set(prev); n.has(pseg) ? n.delete(pseg) : n.add(pseg); return n; });

  const onLinked = (proj: LinkedProject) => {
    const pseg = proj.pseg || proj.path;
    setExtra((prev) => (prev.some((p) => (p.pseg || p.path) === pseg) ? prev : [...prev, proj]));
    setSelected((prev) => new Set(prev).add(pseg));
  };

  const save = async () => {
    if (selected.size === 0) return;
    setSaving(true); setError(null);
    try {
      await setFeatureProjects(feature.id, [...selected]);
      onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSaving(false);
    }
  };

  return (
    <Modal title={`# projects · ${feature.name}`} onCancel={onClose} testid="projects-modal" wide>
      <div className="w-[460px] max-w-[92vw] flex flex-col" data-testid="projects-modal-body">
        <p className="px-4 pt-2 pb-1 text-[11px] text-text-3">Select the projects this feature works across. Sessions get these folders as working dirs.</p>

        <div className="max-h-[300px] overflow-auto p-2" data-testid="projects-modal-list">
          {all.length === 0 && <div className="px-2 py-3 text-text-3 text-[11px] italic font-mono">no projects yet — link one below</div>}
          {all.map((p) => {
            const on = selected.has(p.pseg);
            const n = countFor(p.pseg);
            return (
              <button
                key={p.pseg}
                type="button"
                data-testid={`projects-modal-opt-${p.pseg}`}
                aria-pressed={on}
                onClick={() => toggle(p.pseg)}
                className={'w-full flex items-center gap-2.5 px-2.5 py-2 rounded-md text-left transition-colors ' + (on ? 'bg-accent-bg' : 'hover:bg-bg-2')}
              >
                <span className={'w-4 h-4 rounded-sm grid place-items-center text-[11px] shrink-0 border ' + (on ? 'bg-accent border-accent text-bg-0' : 'border-border-2 text-transparent')}>✓</span>
                <span className="flex flex-col min-w-0 flex-1">
                  <span className="text-[12px] text-text-1 font-mono truncate">{p.name}</span>
                  <span className="text-[10px] text-text-3 font-mono truncate" title={p.path}>{p.path}</span>
                </span>
                {n > 0 && <span className="text-[10px] text-text-2 shrink-0">{n} session{n === 1 ? '' : 's'}</span>}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          data-testid="projects-modal-link"
          onClick={() => setChooserOpen(true)}
          className="mx-2 my-1 px-2.5 py-2 rounded-md border border-dashed border-border-2 text-[12px] text-accent hover:border-accent transition-colors flex items-center gap-2"
        >＋ Link new project…</button>

        {error && <div className="px-4 py-1 text-err text-[11px] font-mono" data-testid="projects-modal-error">{error}</div>}

        <div className="flex items-center gap-3 px-4 py-3 border-t border-border-1">
          <span className="text-[10px] text-text-3" data-testid="projects-modal-gate">
            <span className={selected.size > 0 ? 'text-ok' : 'text-warn'}>{selected.size} selected</span> · at least 1 required
          </span>
          <span className="flex-1" />
          <button type="button" onClick={onClose} className="text-[12px] text-text-2 border border-border-2 rounded-sm px-3 py-1 hover:text-text-1">Cancel</button>
          <button
            type="button"
            data-testid="projects-modal-save"
            disabled={selected.size === 0 || saving}
            onClick={save}
            className="text-[12px] text-bg-0 rounded-sm px-3 py-1 font-semibold disabled:opacity-50"
            style={{ background: 'linear-gradient(135deg,var(--accent),#5ad6ff)' }}
          >{saving ? 'saving…' : 'Save'}</button>
        </div>
      </div>
      {chooserOpen && <FolderChooser onClose={() => setChooserOpen(false)} onLinked={onLinked} />}
    </Modal>
  );
}

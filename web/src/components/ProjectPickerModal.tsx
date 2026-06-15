// Pick a project to spawn an adhoc session into (Untracked "+ session", or any feature with no
// resolvable project). Lists the configured projects to choose from, plus a "Link new project"
// button that opens the folder chooser — NO free-text path input. Choosing (or linking) a project
// fires onPick(path).
import { useState } from 'react';
import Modal from './Modal';
import FolderChooser from './FolderChooser';
import type { ProjectSummary } from '../types';

export default function ProjectPickerModal({
  title, projects, onPick, onClose,
}: {
  title: string;
  projects: ProjectSummary[];
  onPick: (path: string) => void;
  onClose: () => void;
}) {
  const [chooserOpen, setChooserOpen] = useState(false);
  const pick = (path: string) => { onPick(path); onClose(); };

  return (
    <Modal title={title} onCancel={onClose} testid="project-picker" wide>
      <div className="w-[480px] max-w-[92vw] flex flex-col" data-testid="project-picker-body">
        <div className="max-h-[300px] overflow-auto p-1.5" data-testid="project-picker-list">
          {projects.length === 0 && (
            <div className="px-2 py-3 text-text-3 text-[11px] italic font-mono">no projects yet — link one below</div>
          )}
          {projects.map((p) => (
            <button
              key={p.path}
              type="button"
              data-testid={`project-pick-${p.pseg || p.path}`}
              onClick={() => pick(p.path)}
              className="w-full flex flex-col items-start px-2.5 py-2 rounded-md hover:bg-bg-2 text-left transition-colors"
            >
              <span className="text-[12px] text-text-1 font-mono truncate max-w-full">{p.name}</span>
              <span className="text-[10px] text-text-3 font-mono truncate max-w-full" title={p.path}>{p.path}</span>
            </button>
          ))}
        </div>
        <button
          type="button"
          data-testid="project-picker-link"
          onClick={() => setChooserOpen(true)}
          className="mx-1.5 my-1 px-2.5 py-2 rounded-md border border-dashed border-border-2 text-[12px] text-accent hover:border-accent transition-colors flex items-center gap-2"
        >＋ Link new project…</button>
      </div>
      {chooserOpen && <FolderChooser onClose={() => setChooserOpen(false)} onLinked={(proj) => pick(proj.path)} />}
    </Modal>
  );
}

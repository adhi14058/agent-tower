import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';

export interface MenuItem {
  label: string;
  onClick?: () => void;
  danger?: boolean;
  disabled?: boolean;
  separator?: boolean;     // a divider; label ignored
}

interface MenuState { x: number; y: number; items: MenuItem[]; }
type OpenMenu = (e: { clientX: number; clientY: number; preventDefault: () => void }, items: MenuItem[]) => void;

const Ctx = createContext<OpenMenu>(() => {});
export function useContextMenu(): OpenMenu { return useContext(Ctx); }

export function ContextMenuProvider({ children }: { children: ReactNode }) {
  const [menu, setMenu] = useState<MenuState | null>(null);

  const openMenu = useCallback<OpenMenu>((e, items) => {
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY, items });
  }, []);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (ev: KeyboardEvent) => { if (ev.key === 'Escape') { ev.stopPropagation(); close(); } };
    window.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [menu]);

  return (
    <Ctx.Provider value={openMenu}>
      {children}
      {menu && (
        <div
          data-testid="context-menu"
          role="menu"
          className="glass-overlay animate-panelFade fixed z-50 min-w-[160px] border border-border-hairline rounded-md shadow-overlay py-1"
          style={{ left: Math.min(menu.x, window.innerWidth - 180), top: Math.min(menu.y, window.innerHeight - 8 - menu.items.length * 28) }}
          onClick={(e) => e.stopPropagation()}
        >
          {menu.items.map((it, i) =>
            it.separator ? (
              <div key={i} className="h-px bg-border-1 my-1 mx-1.5" />
            ) : (
              <button
                key={i}
                type="button"
                role="menuitem"
                disabled={it.disabled}
                data-testid={`ctx-item-${it.label}`}
                onClick={() => { setMenu(null); it.onClick && it.onClick(); }}
                className={
                  'w-full text-left px-3 py-1 font-mono text-xs transition-colors ' +
                  (it.disabled ? 'text-text-3 cursor-default ' : 'hover:bg-bg-2 ') +
                  (it.danger ? 'text-err' : 'text-text-2 hover:text-text-1')
                }
              >
                {it.label}
              </button>
            ),
          )}
        </div>
      )}
    </Ctx.Provider>
  );
}

// A draggable vertical splitter between two horizontal panes. The parent owns the
// pane size (px) and a persistence key; the splitter reports drag deltas and the
// parent clamps + persists to localStorage. Keyboard-accessible (arrow keys move
// the boundary), ARIA separator role.
import { useCallback, useRef } from 'react';

interface SplitterProps {
  onResize: (dx: number) => void;
  ariaLabel?: string;
  step?: number;
}

export default function Splitter({ onResize, ariaLabel = 'Resize panel', step = 24 }: SplitterProps) {
  const draggingRef = useRef(false);
  const lastXRef = useRef(0);

  const onPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    draggingRef.current = true;
    lastXRef.current = e.clientX;
    e.currentTarget.setPointerCapture(e.pointerId);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }, []);

  const onPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    const dx = e.clientX - lastXRef.current;
    lastXRef.current = e.clientX;
    if (dx !== 0) onResize(dx);
  }, [onResize]);

  const onPointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  }, []);

  const onKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft') { onResize(-step); e.preventDefault(); }
    else if (e.key === 'ArrowRight') { onResize(step); e.preventDefault(); }
  }, [onResize, step]);

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={ariaLabel}
      tabIndex={0}
      data-testid="splitter"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onKeyDown={onKeyDown}
      className="relative w-1 shrink-0 cursor-col-resize bg-border-1 hover:bg-accent focus:bg-accent focus:outline-none transition-colors"
    >
      {/* Wider invisible hit area so the 1px line is easy to grab. */}
      <span className="absolute inset-y-0 -left-1.5 -right-1.5" aria-hidden />
    </div>
  );
}

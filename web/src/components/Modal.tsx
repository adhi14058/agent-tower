// A Phosphor-themed modal: centered card, opaque backdrop, Esc-cancel + initial-focus
// (no Tab trap). No filled buttons. Rendered by DialogProvider, not used directly.
import { useEffect, useRef } from 'react';

interface ModalProps {
  title?: string;
  onCancel: () => void;
  children: React.ReactNode;
  testid?: string;
  // `wide` raises the max width so wider bodies (folder chooser, projects modal) fit INSIDE the
  // card — otherwise a body wider than the card overflows it and renders with no background.
  wide?: boolean;
}

export default function Modal({ title, onCancel, children, testid = 'modal', wide = false }: ModalProps) {
  const cardRef = useRef<HTMLDivElement>(null);

  // Mount-only: focus the first focusable element once when the dialog opens.
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      cardRef.current?.querySelector<HTMLElement>('input,button,textarea,select')?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, []);

  // Re-registers the Esc listener when onCancel changes (fresh arrow each render from
  // DialogProvider), but never triggers a focus steal.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onCancel(); } };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [onCancel]);

  return (
    <div
      data-testid={`${testid}-backdrop`}
      className="glass-scrim fixed inset-0 z-50 grid place-items-center"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}
    >
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-label={title || 'Dialog'}
        data-testid={testid}
        className={`glass-overlay animate-modalIn min-w-[320px] ${wide ? 'max-w-[600px]' : 'max-w-[480px]'} rounded-md border border-border-hairline shadow-modal font-mono`}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {title && (
          <div className="px-4 py-2 border-b border-border-1 text-text-1 text-sm">{title}</div>
        )}
        <div className="px-4 py-3 text-text-2 text-sm">{children}</div>
      </div>
    </div>
  );
}

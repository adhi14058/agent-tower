// Imperative dialog API mounted once at the app root. useDialog() returns
// promise-based alert/confirm/prompt/pick that replace window.alert/confirm/prompt.
import { createContext, useCallback, useMemo, useRef, useState } from 'react';
import Modal from './Modal';

export interface PickOption { value: string; label: string }
export interface DialogApi {
  alert(message: string, opts?: { title?: string }): Promise<void>;
  confirm(message: string, opts?: { title?: string; danger?: boolean; okLabel?: string }): Promise<boolean>;
  prompt(label: string, opts?: { title?: string; default?: string; placeholder?: string }): Promise<string | null>;
  pick(opts: { title?: string; options: PickOption[]; allowCreate?: boolean }): Promise<string | null>;
}

// eslint-disable-next-line react-refresh/only-export-components
export const DialogContext = createContext<DialogApi | null>(null);

type Req =
  | { kind: 'alert'; message: string; title?: string; resolve: (v: void) => void }
  | { kind: 'confirm'; message: string; title?: string; danger?: boolean; okLabel?: string; resolve: (v: boolean) => void }
  | { kind: 'prompt'; label: string; title?: string; placeholder?: string; resolve: (v: string | null) => void }
  | { kind: 'pick'; title?: string; options: PickOption[]; allowCreate?: boolean; resolve: (v: string | null) => void };

const btn = 'px-3 py-1 rounded-sm border font-mono text-xs transition-colors ';
const btnPlain = btn + 'border-border-2 text-text-2 hover:border-accent hover:text-text-1';
const btnPrimary = btn + 'border-accent text-accent hover:bg-bg-2';
const btnDanger = btn + 'border-border-2 text-text-2 hover:border-err hover:text-err';

export default function DialogProvider({ children }: { children: React.ReactNode }) {
  const [req, setReq] = useState<Req | null>(null);
  const [field, setField] = useState('');

  // reqRef tracks the live req value so the memoised api methods can read it
  // without taking req as a dependency (which would recreate api on every open/close).
  const reqRef = useRef<Req | null>(null);
  reqRef.current = req;

  const close = useCallback(() => setReq(null), []);

  const api = useMemo<DialogApi>(() => ({
    alert: (message, opts) => {
      if (reqRef.current !== null) {
        console.warn('[dialog] a dialog is already open; ignoring concurrent request');
        return Promise.resolve(undefined);
      }
      return new Promise((resolve) => setReq({ kind: 'alert', message, title: opts?.title, resolve }));
    },
    confirm: (message, opts) => {
      if (reqRef.current !== null) {
        console.warn('[dialog] a dialog is already open; ignoring concurrent request');
        return Promise.resolve(false);
      }
      return new Promise((resolve) =>
        setReq({ kind: 'confirm', message, title: opts?.title, danger: opts?.danger, okLabel: opts?.okLabel, resolve }));
    },
    prompt: (label, opts) => {
      if (reqRef.current !== null) {
        console.warn('[dialog] a dialog is already open; ignoring concurrent request');
        return Promise.resolve(null);
      }
      setField(opts?.default ?? '');
      return new Promise((resolve) =>
        setReq({ kind: 'prompt', label, title: opts?.title, placeholder: opts?.placeholder, resolve }));
    },
    pick: (opts) => {
      if (reqRef.current !== null) {
        console.warn('[dialog] a dialog is already open; ignoring concurrent request');
        return Promise.resolve(null);
      }
      setField('');
      return new Promise((resolve) =>
        setReq({ kind: 'pick', title: opts.title, options: opts.options, allowCreate: opts.allowCreate, resolve }));
    },
  }), []);

  const settle = (value: unknown) => { const r = req; close(); if (r) (r.resolve as (v: unknown) => void)(value); };

  return (
    <DialogContext.Provider value={api}>
      {children}
      {req && (
        <Modal title={req.title ?? defaultTitle(req)} onCancel={() => settle(cancelValue(req))} testid="dialog">
          {req.kind === 'alert' && (
            <>
              <p className="whitespace-pre-wrap" data-testid="dialog-message">{req.message}</p>
              <div className="mt-4 flex justify-end gap-2">
                <button type="button" className={btnPrimary} data-testid="dialog-ok" onClick={() => settle(undefined)}>OK</button>
              </div>
            </>
          )}
          {req.kind === 'confirm' && (
            <>
              <p className="whitespace-pre-wrap" data-testid="dialog-message">{req.message}</p>
              <div className="mt-4 flex justify-end gap-2">
                <button type="button" className={btnPlain} data-testid="dialog-cancel" onClick={() => settle(false)}>Cancel</button>
                <button type="button" className={req.danger ? btnDanger : btnPrimary} data-testid="dialog-ok" onClick={() => settle(true)}>
                  {req.okLabel ?? 'OK'}
                </button>
              </div>
            </>
          )}
          {req.kind === 'prompt' && (
            <form onSubmit={(e) => { e.preventDefault(); settle(field.trim() || null); }}>
              <label className="block text-text-2 mb-1">{req.label}</label>
              <input
                autoFocus value={field} placeholder={req.placeholder}
                onChange={(e) => setField(e.target.value)} data-testid="dialog-prompt-input"
                className="w-full bg-bg-0 text-text-1 px-2 py-1 rounded-sm border border-border-2 focus:border-accent outline-none"
              />
              <div className="mt-4 flex justify-end gap-2">
                <button type="button" className={btnPlain} data-testid="dialog-cancel" onClick={() => settle(null)}>Cancel</button>
                <button type="submit" className={btnPrimary} data-testid="dialog-ok">OK</button>
              </div>
            </form>
          )}
          {req.kind === 'pick' && (
            <>
              <div className="max-h-60 overflow-auto flex flex-col gap-1" data-testid="dialog-options">
                {req.options.map((o) => (
                  <button key={o.value} type="button" data-testid={`dialog-option-${o.value}`}
                    className="text-left px-2 py-1 rounded-sm border border-border-2 text-text-1 hover:border-accent transition-colors"
                    onClick={() => settle(o.value)}>{o.label}</button>
                ))}
              </div>
              {req.allowCreate && (
                <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (field.trim()) settle(field.trim()); }}>
                  <input value={field} onChange={(e) => setField(e.target.value)} placeholder="New…" data-testid="dialog-create-input"
                    className="flex-1 bg-bg-0 text-text-1 px-2 py-1 rounded-sm border border-border-2 focus:border-accent outline-none" />
                  <button type="submit" className={btnPrimary} data-testid="dialog-create">Create</button>
                </form>
              )}
              <div className="mt-3 flex justify-end">
                <button type="button" className={btnPlain} data-testid="dialog-cancel" onClick={() => settle(null)}>Cancel</button>
              </div>
            </>
          )}
        </Modal>
      )}
    </DialogContext.Provider>
  );
}

function defaultTitle(r: Req): string {
  return { alert: 'Notice', confirm: 'Confirm', prompt: 'Input', pick: 'Choose' }[r.kind];
}
function cancelValue(r: Req): unknown {
  return r.kind === 'confirm' ? false : r.kind === 'alert' ? undefined : null;
}

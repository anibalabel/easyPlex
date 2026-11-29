import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Trash2, X } from 'lucide-react';

const ConfirmContext = createContext(async () => false);

export function ConfirmProvider({ children }) {
  const [dialog, setDialog] = useState(null);
  const resolverRef = useRef(null);

  const settle = useCallback((accepted) => {
    const resolve = resolverRef.current;
    resolverRef.current = null;
    setDialog(null);
    if (resolve) resolve(Boolean(accepted));
  }, []);

  const confirm = useCallback((input, legacyOpts = {}) => {
    if (resolverRef.current) {
      resolverRef.current(false);
      resolverRef.current = null;
    }
    const opts = typeof input === 'string' ? { message: input, ...legacyOpts } : { ...(input || {}) };
    setDialog({
      title: opts.title || 'Confirm Deletion',
      message: opts.message || 'Are you sure you want to proceed?',
      detail: opts.detail || '',
      confirmText: opts.confirmText || 'Delete',
      cancelText: opts.cancelText || 'Cancel',
      tone: opts.tone === 'warning' ? 'warning' : opts.tone === 'primary' ? 'primary' : 'danger',
    });
    return new Promise((resolve) => {
      resolverRef.current = resolve;
    });
  }, []);

  useEffect(() => {
    if (!dialog) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') settle(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dialog, settle]);

  const iconBoxClass =
    dialog?.tone === 'warning'
      ? 'bg-amber-500/15 border-amber-500/30 text-amber-500 dark:text-amber-400'
      : dialog?.tone === 'primary'
        ? 'bg-indigo-500/15 border-indigo-500/30 text-indigo-500 dark:text-indigo-400'
        : 'bg-rose-500/15 border-rose-500/30 text-rose-500 dark:text-rose-400';

  const confirmBtnClass =
    dialog?.tone === 'warning'
      ? 'bg-amber-600 hover:bg-amber-500 shadow-amber-600/20'
      : dialog?.tone === 'primary'
        ? 'bg-indigo-600 hover:bg-indigo-500 shadow-indigo-600/20'
        : 'bg-rose-600 hover:bg-rose-500 shadow-rose-600/25';

  const modalNode = dialog ? (
    <div
      className="fixed inset-0 z-[9998] flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-sm"
      onClick={() => settle(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden"
      >
        <div className="p-6">
          <div className="flex items-start gap-4">
            <div className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border ${iconBoxClass}`}>
              {dialog.tone === 'warning' ? <AlertTriangle className="h-5 w-5" /> : <Trash2 className="h-5 w-5" />}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-start justify-between gap-2">
                <h3 className="text-base font-semibold text-slate-900 dark:text-white leading-snug">
                  {dialog.title}
                </h3>
                <button
                  type="button"
                  onClick={() => settle(false)}
                  aria-label="Close"
                  className="-mt-1 -mr-1 rounded-lg p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                {dialog.message}
              </p>
              {dialog.detail && (
                <div className="mt-3 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-700 dark:text-amber-300 leading-relaxed">
                  {dialog.detail}
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 px-6 py-3.5 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={() => settle(false)}
            className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
          >
            {dialog.cancelText}
          </button>
          <button
            type="button"
            onClick={() => settle(true)}
            className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white shadow-sm transition-colors ${confirmBtnClass}`}
          >
            <Trash2 className="h-3.5 w-3.5" />
            {dialog.confirmText}
          </button>
        </div>
      </div>
    </div>
  ) : null;

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {modalNode && (typeof document !== 'undefined' ? createPortal(modalNode, document.body) : modalNode)}
    </ConfirmContext.Provider>
  );
}

export function useConfirm() {
  return useContext(ConfirmContext);
}

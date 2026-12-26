import React, { createContext, useCallback, useContext, useRef, useState } from 'react';

type Toast = { id: number; kind: 'ok' | 'error' | 'info'; text: string };
type ToastCtx = { push: (kind: Toast['kind'], text: string) => void; ok: (t: string) => void; error: (t: string) => void };

const Ctx = createContext<ToastCtx | null>(null);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const seq = useRef(1);
  const push = useCallback((kind: Toast['kind'], text: string) => {
    const id = seq.current++;
    setItems((prev) => [...prev.slice(-3), { id, kind, text }]);
    window.setTimeout(() => setItems((prev) => prev.filter((t) => t.id !== id)), 6000);
  }, []);
  const value: ToastCtx = {
    push,
    ok: (t) => push('ok', t),
    error: (t) => push('error', t),
  };
  return (
    <Ctx.Provider value={value}>
      {children}
      <div className="toast-wrap" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`toast ${t.kind === 'info' ? '' : t.kind}`}>
            <span style={{ color: t.kind === 'ok' ? 'var(--ok)' : t.kind === 'error' ? 'var(--danger)' : 'var(--blue)', fontWeight: 800 }}>
              {t.kind === 'ok' ? '✓' : t.kind === 'error' ? '!' : 'i'}
            </span>
            <span className="grow">{t.text}</span>
            <button className="btn btn-ghost btn-sm" style={{ padding: '2px 7px' }} onClick={() => setItems((p) => p.filter((x) => x.id !== t.id))} aria-label="Fechar aviso">×</button>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

export function useToast(): ToastCtx {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useToast precisa estar dentro de ToastProvider');
  return ctx;
}

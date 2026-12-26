import React, { useEffect } from 'react';
import { Icon } from './Icon';
import { statusLabel } from '../lib/format';

export function Spinner({ label }: { label?: string }) {
  return (
    <span className="row" style={{ gap: 8 }}>
      <span className="spinner" />
      {label ? <span className="muted small">{label}</span> : null}
    </span>
  );
}

export function Modal({
  title, children, onClose, maxWidth, footer,
}: { title: string; children: React.ReactNode; onClose: () => void; maxWidth?: number; footer?: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={maxWidth ? { maxWidth } : undefined} role="dialog" aria-modal="true" aria-label={title}>
        <div className="row between" style={{ marginBottom: 12 }}>
          <h3 style={{ marginBottom: 0 }}>{title}</h3>
          <button className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Fechar"><Icon name="x" size={18} /></button>
        </div>
        {children}
        {footer ? <div className="row" style={{ marginTop: 18, justifyContent: 'flex-end' }}>{footer}</div> : null}
      </div>
    </div>
  );
}

export function ConfirmModal({
  title, message, confirmLabel = 'Confirmar', danger, busy, onConfirm, onClose,
}: { title: string; message: React.ReactNode; confirmLabel?: string; danger?: boolean; busy?: boolean; onConfirm: () => void; onClose: () => void }) {
  return (
    <Modal title={title} onClose={onClose} maxWidth={460} footer={
      <>
        <button className="btn" onClick={onClose} disabled={busy}>Cancelar</button>
        <button className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} onClick={onConfirm} disabled={busy}>
          {busy ? <Spinner /> : null}{confirmLabel}
        </button>
      </>
    }>
      <div className="muted" style={{ fontSize: 14 }}>{message}</div>
    </Modal>
  );
}

export function Badge({ tone, children }: { tone?: 'purple' | 'blue' | 'ok' | 'warn' | 'danger'; children: React.ReactNode }) {
  return <span className={`badge ${tone || ''}`}>{children}</span>;
}

const STATUS_TONE: Record<string, 'purple' | 'blue' | 'ok' | 'warn' | 'danger'> = {
  waiting: 'warn', queued: 'warn', submitting: 'blue', processing: 'blue', completed: 'ok', ready: 'ok', paid: 'ok', active: 'ok',
  failed: 'danger', canceled: 'danger', rejected: 'danger', pending: 'warn', draft: '',
};

export function StatusBadge({ status }: { status?: string | null }) {
  return <span className={`badge ${STATUS_TONE[status || ''] || ''}`}>{statusLabel(status)}</span>;
}

export function Empty({ icon = 'sparkles', title, children, action }: { icon?: string; title: string; children?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="empty">
      <div style={{ width: 46, height: 46, borderRadius: 14, background: 'var(--grad-soft)', border: '1px solid rgba(130,87,255,0.4)', display: 'grid', placeItems: 'center', margin: '0 auto 12px', color: '#c0adff' }}>
        <Icon name={icon} size={22} />
      </div>
      <h3>{title}</h3>
      {children ? <div className="small" style={{ maxWidth: 460, margin: '0 auto' }}>{children}</div> : null}
      {action ? <div style={{ marginTop: 16 }}>{action}</div> : null}
    </div>
  );
}

export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="alert danger">
      <Icon name="alert" size={18} style={{ color: 'var(--danger)', flex: 'none', marginTop: 1 }} />
      <div className="grow">
        <div className="alert-title">Não foi possível concluir</div>
        <div>{message}</div>
        {onRetry ? <button className="btn btn-sm" style={{ marginTop: 10 }} onClick={onRetry}>Tentar novamente</button> : null}
      </div>
    </div>
  );
}

export function InfoRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="row between" style={{ gap: 12, alignItems: 'flex-start' }}>
      <span className="muted small" style={{ flex: 'none' }}>{label}</span>
      <span style={{ textAlign: 'right', fontSize: 13.5 }}>{children}</span>
    </div>
  );
}

/** Mensagem de erro amigável a partir de ApiError/Error. */
export function errorMessage(err: any): string {
  if (!err) return 'Erro desconhecido.';
  return err.message || String(err);
}

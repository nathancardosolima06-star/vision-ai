export const brl = (value: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(value) || 0);

export function formatDuration(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(Number(sec))) return '—';
  const s = Math.max(0, Number(sec));
  if (s < 60) return `${Math.round(s)}s`;
  const m = Math.floor(s / 60);
  const r = Math.round(s % 60);
  return r ? `${m}min ${r}s` : `${m}min`;
}

export function formatDate(iso?: string | null): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: 'short', year: 'numeric' });
  } catch { return '—'; }
}

export function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch { return '—'; }
}

export function formatBytes(bytes: number | null | undefined): string {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export const STATUS_LABELS: Record<string, string> = {
  waiting: 'Aguardando',
  queued: 'Na fila',
  submitting: 'Enviando ao provedor',
  processing: 'Processando',
  completed: 'Concluído',
  failed: 'Falhou',
  canceled: 'Cancelado',
  cancelled: 'Cancelado',
  draft: 'Rascunho',
  ready: 'Pronto',
  pending: 'Pendente',
  paid: 'Pago',
  active: 'Ativa',
  refunded: 'Reembolsado',
  rejected: 'Recusado',
};

export const statusLabel = (s?: string | null) => (s ? STATUS_LABELS[s] || s : '—');

export function modeLabel(mode: string): string {
  return ({ text_to_video: 'Texto para vídeo', image_to_video: 'Imagem para vídeo', video_to_video: 'Vídeo para vídeo' } as Record<string, string>)[mode] || mode;
}

/** URL autenticada para baixar/abrir um arquivo privado (usa token na query apenas para navegação direta). */
export function downloadWithAuth(url: string, filename?: string) {
  const a = document.createElement('a');
  a.href = url;
  if (filename) a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

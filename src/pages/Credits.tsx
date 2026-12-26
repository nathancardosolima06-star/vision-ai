import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../lib/api';
import { useAuth } from '../state/AuthContext';
import { Icon } from '../components/Icon';
import { Empty, ErrorBox, Spinner, errorMessage } from '../components/ui';
import { formatDateTime } from '../lib/format';

type Tx = {
  id: string; kind: string; amount: number; bucket?: string | null; balanceAfter?: number | null;
  description?: string | null; createdAt: string; generationId?: string | null;
};

const KIND_LABEL: Record<string, string> = {
  trial_daily: 'Créditos diários do teste grátis',
  daily_grant: 'Renovação diária',
  monthly_grant: 'Créditos mensais do plano',
  reservation: 'Reserva para geração',
  charge: 'Consumo de geração',
  refund: 'Estorno',
  admin_adjust: 'Ajuste administrativo',
  expiration: 'Expiração',
  daily_expire: 'Expiração de créditos diários',
};

export default function Credits() {
  const { wallet, refresh } = useAuth();
  const [txs, setTxs] = useState<Tx[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('');

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      await refresh();
      const out = await api<{ transactions: Tx[] }>('/wallet/transactions');
      setTxs(out.transactions || []);
    } catch (err) { setError(errorMessage(err)); } finally { setLoading(false); }
  }, [refresh]);
  useEffect(() => { load(); }, [load]);

  const filtered = filter === 'daily' ? txs.filter((t) => t.bucket === 'daily')
    : filter === 'monthly' ? txs.filter((t) => t.bucket === 'monthly')
    : filter === 'generation' ? txs.filter((t) => t.bucket === 'generation' || t.generationId)
    : txs;

  const unlimited = !!wallet?.unlimited;

  return (
    <div className="stack">
      <div className="section-head">
        <div>
          <h2>Créditos</h2>
          <p className="muted small">Os três saldos são separados: créditos diários, créditos mensais do plano e créditos administrativos especiais. Ao gerar, o servidor usa primeiro os diários e depois os mensais.</p>
        </div>
        <Link to="/planos" className="btn btn-primary"><Icon name="star" size={16} /> Ver planos</Link>
      </div>

      {error ? <ErrorBox message={error} onRetry={load} /> : null}

      <div className="grid grid-3">
        <div className="card stat">
          <div className="stat-label">Saldo disponível</div>
          {wallet ? (
            unlimited ? (
              <><div className="stat-value gradient-text">Ilimitado</div><div className="tiny muted">Conta administrativa especial — nenhuma cobrança é feita.</div></>
            ) : (
              <><div className="stat-value">{Math.floor(wallet.available)}</div><div className="tiny muted">Diários: {Math.floor(wallet.daily)} · Mensais: {Math.floor(wallet.monthly)}</div></>
            )
          ) : <Spinner />}
        </div>
        <div className="card stat">
          <div className="stat-label">Créditos diários</div>
          {wallet ? (
            unlimited ? <div className="stat-value gradient-text">Ilimitado</div> : (
              <>
                <div className="stat-value">{Math.floor(wallet.daily)}</div>
                <div className="tiny muted">Limite de {wallet.dailyCredits ?? 75} por dia. Não acumulam: o que não for usado expira na renovação diária.</div>
              </>
            )
          ) : <Spinner />}
        </div>
        <div className="card stat">
          <div className="stat-label">Créditos mensais</div>
          {wallet ? (
            unlimited ? <div className="stat-value gradient-text">Ilimitado</div> : (
              <>
                <div className="stat-value">{Math.floor(wallet.monthly)}</div>
                <div className="tiny muted">Créditos do plano {wallet.planName || wallet.planId}, válidos no ciclo da assinatura.</div>
              </>
            )
          ) : <Spinner />}
        </div>
      </div>

      {wallet && !unlimited ? (
        <div className="card">
          <div className="card-title"><Icon name="info" size={16} style={{ color: '#b29bff' }} /> Como os créditos funcionam</div>
          <ul className="small muted" style={{ paddingLeft: 18, lineHeight: 1.8 }}>
            <li>O custo é proporcional à duração, em blocos de 5 segundos arredondados para cima: {wallet.planLimits?.creditsPer5s ?? '—'} crédito(s) por bloco no seu plano.</li>
            <li>Os créditos são reservados ao iniciar a tarefa e confirmados somente quando o provedor entrega o vídeo.</li>
            <li>Se a geração falhar por causa da plataforma ou do provedor, os créditos são estornados automaticamente e registrados no histórico.</li>
            <li>Os créditos diários de {wallet.dailyCredits ?? 75} são renovados uma vez por dia (fuso America/Sao_Paulo) e não acumulam de um dia para outro.</li>
          </ul>
        </div>
      ) : null}

      <div className="card">
        <div className="row between" style={{ marginBottom: 8 }}>
          <div className="card-title" style={{ margin: 0 }}><Icon name="history" size={16} style={{ color: '#b29bff' }} /> Histórico de movimentações</div>
          <div className="row" style={{ gap: 6 }}>
            <button className={`chip${!filter ? ' active' : ''}`} onClick={() => setFilter('')}>Todas</button>
            <button className={`chip${filter === 'daily' ? ' active' : ''}`} onClick={() => setFilter('daily')}>Diários</button>
            <button className={`chip${filter === 'monthly' ? ' active' : ''}`} onClick={() => setFilter('monthly')}>Mensais</button>
            <button className={`chip${filter === 'generation' ? ' active' : ''}`} onClick={() => setFilter('generation')}>Gerações</button>
          </div>
        </div>
        {loading ? <Spinner label="Carregando histórico..." /> : filtered.length === 0 ? (
          <Empty icon="history" title="Nenhuma movimentação ainda">Suas reservas, consumos, estornos e renovações aparecem aqui com data e saldo resultante.</Empty>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr><th>Data</th><th>Movimento</th><th>Origem</th><th style={{ textAlign: 'right' }}>Créditos</th></tr>
              </thead>
              <tbody>
                {filtered.map((t) => (
                  <tr key={t.id}>
                    <td className="tiny muted" style={{ whiteSpace: 'nowrap' }}>{formatDateTime(t.createdAt)}</td>
                    <td>
                      <div className="small">{KIND_LABEL[t.kind] || t.kind}</div>
                      {t.description ? <div className="tiny muted">{t.description}</div> : null}
                    </td>
                    <td><span className="badge">{t.bucket === 'daily' ? 'Diário' : t.bucket === 'monthly' ? 'Mensal' : t.bucket === 'generation' ? 'Geração' : t.bucket === 'admin' ? 'Administrativo' : '—'}</span></td>
                    <td style={{ textAlign: 'right', fontWeight: 600, color: t.amount >= 0 ? 'var(--ok)' : 'var(--danger)' }}>
                      {t.amount > 0 ? `+${t.amount}` : t.amount}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

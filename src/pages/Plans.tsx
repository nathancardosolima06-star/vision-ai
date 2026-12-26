import React, { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../lib/api';
import { useAuth } from '../state/AuthContext';
import { useToast } from '../components/Toast';
import { Icon } from '../components/Icon';
import { ErrorBox, Modal, Spinner, errorMessage } from '../components/ui';
import { brl, formatDateTime, formatDuration } from '../lib/format';

type Plan = {
  id: string; name: string; price: number; priceLabel?: string; monthlyCredits: number; dailyCredits: number;
  trialDays?: number; maxResolution: string; maxDurationSec: number; maxUploadDurationSec: number;
  creditsPer5s: number; features?: string[]; highlight?: boolean;
};

type PixOut = {
  paymentId: string; qrCode?: string; qrCodeBase64?: string; ticketUrl?: string; expiresAt?: string; notice?: string;
  simulated?: boolean;
};

type Payment = {
  id: string; planId: string; amount: number; status: string; method?: string; createdAt: string; paidAt?: string | null; description?: string | null;
};

export default function Plans() {
  const { user, wallet, refresh } = useAuth();
  const toast = useToast();
  const [plans, setPlans] = useState<Plan[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [payments, setPayments] = useState<Payment[]>([]);
  const [billing, setBilling] = useState<any>(null);
  const [busyPlan, setBusyPlan] = useState('');
  const [pix, setPix] = useState<PixOut | null>(null);
  const [pixLoading, setPixLoading] = useState(false);
  const [cancelAsk, setCancelAsk] = useState(false);
  const [cancelBusy, setCancelBusy] = useState(false);

  async function load() {
    setLoading(true); setError('');
    try {
      const out = await api<{ plans: Plan[] }>('/plans');
      setPlans(out.plans || []);
      if (user) {
        const b = await api<{ payments: Payment[]; status: any }>('/billing/payments');
        setPayments(b.payments || []);
        setBilling(b.status || null);
      }
    } catch (err) { setError(errorMessage(err)); } finally { setLoading(false); }
  }
  useEffect(() => { load(); }, [user?.id]);
  // eslint-disable-next-line react-hooks/exhaustive-deps

  async function choosePlan(plan: Plan) {
    if (!user) { window.location.href = '/cadastro'; return; }
    if (plan.id === 'trial') { toast.error('O teste grátis é ativado automaticamente ao criar a conta.'); return; }
    setBusyPlan(plan.id);
    try {
      if (billing?.configured) {
        const out = await api<any>('/billing/subscribe', { method: 'POST', body: { planId: plan.id } });
        if (out?.initPoint) { window.location.href = out.initPoint; return; }
        toast.error('O gateway não retornou o link de pagamento. Tente o Pix.');
      } else {
        setPixLoading(true);
        const out = await api<PixOut>('/billing/pix', { method: 'POST', body: { planId: plan.id } });
        setPix(out);
      }
    } catch (err) { toast.error(errorMessage(err)); } finally { setBusyPlan(''); setPixLoading(false); }
  }

  async function confirmPix() {
    if (!pix) return;
    try {
      const out = await api<{ status: string; paid: boolean }>(`/billing/payments/${pix.paymentId}`);
      if (out.paid) {
        toast.ok('Pagamento confirmado! Seu plano foi ativado.');
        setPix(null);
        await refresh();
        await load();
      } else {
        toast.error('O gateway ainda não confirmou o pagamento. Aguarde a confirmação automática do webhook.');
      }
    } catch (err) { toast.error(errorMessage(err)); }
  }

  async function cancelSubscription() {
    setCancelBusy(true);
    try {
      await api('/billing/cancel', { method: 'POST' });
      toast.ok('Assinatura cancelada. Os créditos já concedidos permanecem válidos até o fim do ciclo.');
      setCancelAsk(false);
      await refresh();
      await load();
    } catch (err) { toast.error(errorMessage(err)); } finally { setCancelBusy(false); }
  }

  const currentPlanId = wallet?.planId || 'trial';
  const sub = wallet?.subscription;

  return (
    <div className="stack">
      <div className="section-head">
        <div>
          <h2>Planos e assinaturas</h2>
          <p className="muted small">Valores em reais (BRL). Todos os limites de duração, resolução e créditos são aplicados no servidor.</p>
        </div>
        {user ? <Link to="/creditos" className="btn"><Icon name="coins" size={16} /> Meus créditos</Link> : null}
      </div>

      {error ? <ErrorBox message={error} onRetry={load} /> : null}
      {loading ? <div className="row"><Spinner label="Carregando planos..." /></div> : null}

      {!loading ? (
        <>
          {user && sub ? (
            <div className="alert info">
              <div>
                <div className="alert-title">Sua assinatura atual: {wallet?.planName || currentPlanId}</div>
                {sub.status === 'active' || sub.status === 'trialing'
                  ? `Ativa${sub.currentPeriodEnd ? ` até ${formatDateTime(sub.currentPeriodEnd)}` : ''}. Créditos diários renovam todo dia; créditos mensais valem por este ciclo.`
                  : `Status: ${sub.status}.`}
              </div>
              {(sub.status === 'active') ? (
                <button className="btn btn-sm btn-danger" onClick={() => setCancelAsk(true)}>Cancelar assinatura</button>
              ) : null}
            </div>
          ) : null}

          <div className="plan-grid">
            {plans.map((p) => {
              const isCurrent = p.id === currentPlanId;
              return (
                <div key={p.id} className={`card plan-card${p.highlight ? ' highlight' : ''}${isCurrent ? ' current' : ''}`}>
                  {p.highlight ? <span className="badge purple plan-tag">Mais popular</span> : null}
                  {isCurrent ? <span className="badge ok plan-tag" style={{ left: 'auto', right: 14 }}>Seu plano</span> : null}
                  <div className="plan-name">{p.name}</div>
                  <div className="plan-price">
                    {p.price === 0 ? 'R$ 0,00' : brl(p.price)}
                    <span className="tiny muted">{p.price === 0 ? (p.trialDays ? ` / ${p.trialDays} dias` : '') : '/mês'}</span>
                  </div>
                  <div className="plan-credits">
                    <strong>{p.monthlyCredits > 0 ? `${p.monthlyCredits.toLocaleString('pt-BR')} créditos mensais` : 'Sem créditos mensais'}</strong>
                    <span className="tiny muted">+ {p.dailyCredits} créditos diários (não acumulam)</span>
                  </div>
                  <ul className="plan-features">
                    {p.trialDays ? <li><Icon name="check" size={14} /> {p.trialDays} dias de utilização gratuita</li> : null}
                    <li><Icon name="check" size={14} /> Resolução máxima: {p.maxResolution.toUpperCase()}</li>
                    <li><Icon name="check" size={14} /> Duração máxima: {formatDuration(p.maxDurationSec)} por vídeo</li>
                    <li><Icon name="check" size={14} /> Upload de vídeo até {formatDuration(p.maxUploadDurationSec)}</li>
                    <li><Icon name="check" size={14} /> Consumo: {p.creditsPer5s} crédito{p.creditsPer5s === 1 ? '' : 's'} a cada 5 segundos</li>
                    {(p.features || []).map((f) => <li key={f}><Icon name="check" size={14} /> {f}</li>)}
                  </ul>
                  {isCurrent ? (
                    <button className="btn" disabled>Plano atual</button>
                  ) : p.id === 'trial' ? (
                    <Link to={user ? '/texto-para-video' : '/cadastro'} className="btn">{user ? 'Usar recursos gratuitos' : 'Criar conta grátis'}</Link>
                  ) : (
                    <button className="btn btn-primary" disabled={busyPlan === p.id || pixLoading} onClick={() => choosePlan(p)}>
                      {busyPlan === p.id || pixLoading ? <Spinner /> : <Icon name="sparkles" size={15} />} Assinar {p.name.replace('Vision AI ', '')}
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          <div className="card">
            <div className="card-title"><Icon name="card" size={16} style={{ color: '#b29bff' }} /> Como funciona o pagamento</div>
            <p className="small muted">
              Os pagamentos são processados pelo Mercado Pago (Pix e cartão com assinatura recorrente).
              {billing && !billing.configured
                ? ' O gateway ainda não está configurado neste ambiente: as credenciais MERCADOPAGO_ACCESS_TOKEN e MERCADOPAGO_WEBHOOK_SECRET precisam ser adicionadas em Settings → Environment variables para habilitar cobranças reais. Nenhuma cobrança fictícia é feita.'
                : ' A confirmação só acontece pelo webhook validado no servidor — o navegador não ativa planos.'}
            </p>
            {billing?.webhookUrl ? <p className="tiny muted">URL de webhook configurada: <code>{billing.webhookUrl}</code></p> : null}
          </div>

          {user && payments.length ? (
            <div className="card">
              <div className="card-title"><Icon name="history" size={16} style={{ color: '#b29bff' }} /> Histórico financeiro</div>
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>Data</th><th>Plano</th><th>Método</th><th>Valor</th><th>Status</th></tr></thead>
                  <tbody>
                    {payments.map((p) => (
                      <tr key={p.id}>
                        <td className="tiny muted" style={{ whiteSpace: 'nowrap' }}>{formatDateTime(p.createdAt)}</td>
                        <td className="small">{p.description || p.planId}</td>
                        <td className="small">{p.method || '—'}</td>
                        <td className="small">{brl(p.amount)}</td>
                        <td><span className={`badge${p.status === 'paid' ? ' ok' : p.status === 'pending' ? ' warn' : ' danger'}`}>{p.status === 'paid' ? 'Pago' : p.status === 'pending' ? 'Pendente' : p.status === 'rejected' ? 'Recusado' : p.status === 'canceled' ? 'Cancelado' : p.status}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </>
      ) : null}

      {pix ? (
        <Modal title="Pagamento Pix" onClose={() => setPix(null)}>
          <div className="stack" style={{ alignItems: 'center', textAlign: 'center' }}>
            {pix.qrCodeBase64 ? <img src={pix.qrCodeBase64.startsWith('data:') ? pix.qrCodeBase64 : `data:image/png;base64,${pix.qrCodeBase64}`} alt="QR Code Pix" style={{ width: 220, height: 220, background: '#fff', borderRadius: 12, padding: 8 }} /> : null}
            {pix.qrCode ? (
              <div className="field" style={{ width: '100%' }}>
                <label htmlFor="pix-code">Código Pix copia e cola</label>
                <textarea id="pix-code" className="textarea" readOnly rows={3} value={pix.qrCode} onFocus={(e) => e.currentTarget.select()} />
                <button className="btn btn-sm" onClick={() => { navigator.clipboard?.writeText(pix.qrCode || ''); toast.ok('Código Pix copiado.'); }}>Copiar código</button>
              </div>
            ) : null}
            {pix.notice ? <div className="alert info small" style={{ textAlign: 'left' }}>{pix.notice}</div> : null}
            {pix.expiresAt ? <span className="tiny muted">Expira em {formatDateTime(pix.expiresAt)}</span> : null}
            <div className="row" style={{ justifyContent: 'center' }}>
              {pix.ticketUrl ? <a className="btn" href={pix.ticketUrl} target="_blank" rel="noreferrer">Abrir no gateway</a> : null}
              <button className="btn btn-primary" onClick={confirmPix}><Icon name="refresh" size={15} /> Verificar pagamento</button>
            </div>
            <span className="tiny muted">A ativação do plano acontece automaticamente quando o gateway confirmar o pagamento no servidor.</span>
          </div>
        </Modal>
      ) : null}

      {cancelAsk ? (
        <Modal title="Cancelar assinatura" onClose={() => setCancelAsk(false)}>
          <div className="stack">
            <p className="small">Tem certeza que deseja cancelar a renovação da sua assinatura? Os créditos já concedidos continuam válidos até o fim do ciclo atual, e você não será cobrado novamente.</p>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => setCancelAsk(false)}>Manter assinatura</button>
              <button className="btn btn-danger" disabled={cancelBusy} onClick={cancelSubscription}>{cancelBusy ? <Spinner /> : null} Cancelar assinatura</button>
            </div>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

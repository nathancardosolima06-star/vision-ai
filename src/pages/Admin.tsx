import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../lib/api';
import { useAuth } from '../state/AuthContext';
import { useToast } from '../components/Toast';
import { Icon } from '../components/Icon';
import { ErrorBox, Modal, Spinner, StatusBadge, errorMessage } from '../components/ui';
import { brl, formatDateTime, formatDuration, formatDate } from '../lib/format';

type Metrics = {
  totalUsers: number; totalVideosGenerated: number; runningTasks: number; failedTasks: number;
  creditsConsumed: number; activeSubscriptions: number; revenueRegistered: number; revenueCurrency: string; estimatedCostUsd: number;
};
type Provider = { id: string; name: string; kind: string; status: string; configured?: boolean; requiredEnv?: string | null; models?: any[]; docsUrl?: string | null; capabilities?: string[] };
type Model = {
  id: string; providerId: string; name: string; modalities: string[]; resolutions: string[]; durations?: number[] | string[] | null;
  maxDurationSec?: number | null; supportsReferenceImages?: boolean; supportsVideoInput?: boolean; supportsAudio?: boolean;
  estimatedCostUsd5s?: number; qualityTier?: string; status: string;
};
type StyleRow = { id: string; name: string; category: string; description?: string | null; prompt_hint: string; is_home: number; sort: number; active: number };
type JobRow = { id: string; generation_id: string; provider_id?: string; model_id?: string; status: string; attempts?: number; progress?: number | null; error?: string | null; created_at: string; updated_at?: string; prompt?: string; mode?: string; cost_credits?: number; resolution?: string; duration_sec?: number };
type LogRow = { id: string; actor_id: string; actor_email?: string; action: string; target?: string | null; details?: any; created_at: string };

const TABS = [
  { id: 'overview', label: 'Visão geral', icon: 'shield' },
  { id: 'users', label: 'Usuários', icon: 'users' },
  { id: 'models', label: 'Provedores e modelos', icon: 'sparkles' },
  { id: 'styles', label: 'Estilos', icon: 'palette' },
  { id: 'jobs', label: 'Tarefas', icon: 'film' },
  { id: 'finance', label: 'Assinaturas e pagamentos', icon: 'card' },
  { id: 'logs', label: 'Auditoria e relatórios', icon: 'clock' },
] as const;
type TabId = typeof TABS[number]['id'];

export default function Admin() {
  const { user } = useAuth();
  const toast = useToast();
  const [tab, setTab] = useState<TabId>('overview');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const [overview, setOverview] = useState<{ metrics: Metrics; providers: Provider[]; generationsByStatus: any[] } | null>(null);
  const [users, setUsers] = useState<any[]>([]);
  const [userQuery, setUserQuery] = useState('');
  const [modelsData, setModelsData] = useState<{ providers: Provider[]; models: Model[] } | null>(null);
  const [styles, setStyles] = useState<StyleRow[]>([]);
  const [jobs, setJobs] = useState<JobRow[]>([]);
  const [jobStatus, setJobStatus] = useState('');
  const [finance, setFinance] = useState<{ payments: any[]; subscriptions: any[]; billing: any } | null>(null);
  const [logs, setLogs] = useState<LogRow[]>([]);
  const [reports, setReports] = useState<any>(null);

  const [editingStyle, setEditingStyle] = useState<StyleRow | null>(null);
  const [creditModal, setCreditModal] = useState<any | null>(null);
  const [creditAmount, setCreditAmount] = useState('');
  const [creditBucket, setCreditBucket] = useState<'daily' | 'monthly'>('monthly');
  const [creditNote, setCreditNote] = useState('');
  const [busy, setBusy] = useState(false);

  const loadTab = useCallback(async (t: TabId, q = userQuery, js = jobStatus) => {
    setLoading(true); setError('');
    try {
      if (t === 'overview') setOverview(await api('/admin/overview'));
      else if (t === 'users') {
        const out = await api<{ users: any[] }>(`/admin/users${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`);
        setUsers(out.users || []);
      } else if (t === 'models') setModelsData(await api('/admin/providers'));
      else if (t === 'styles') {
        const out = await api<{ styles: StyleRow[] }>('/admin/styles');
        setStyles(out.styles || []);
      } else if (t === 'jobs') {
        const out = await api<{ jobs: JobRow[] }>(`/admin/jobs${js ? `?status=${encodeURIComponent(js)}` : ''}`);
        setJobs(out.jobs || []);
      } else if (t === 'finance') setFinance(await api('/admin/payments'));
      else if (t === 'logs') {
        const [l, r] = await Promise.all([api<{ logs: LogRow[] }>('/admin/logs'), api('/admin/reports')]);
        setLogs(l.logs || []); setReports(r);
      }
    } catch (err) { setError(errorMessage(err)); } finally { setLoading(false); }
  }, [userQuery, jobStatus]);

  useEffect(() => { loadTab(tab); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [tab]);

  if (!user?.isAdmin) {
    return (
      <div className="card">
        <div className="card-title"><Icon name="shield" size={17} style={{ color: '#b29bff' }} /> Acesso restrito</div>
        <p className="small muted">O painel administrativo é exclusivo para contas administradoras autorizadas.</p>
        <Link to="/" className="btn btn-sm" style={{ marginTop: 10 }}>Voltar ao início</Link>
      </div>
    );
  }

  async function toggleProvider(p: Provider) {
    const next = p.status === 'active' ? 'disabled' : 'active';
    try {
      await api(`/admin/providers/${p.id}`, { method: 'PATCH', body: { status: next } });
      toast.ok(`${p.name}: ${next === 'active' ? 'ativado' : 'desativado'}.`);
      loadTab('models');
    } catch (err) { toast.error(errorMessage(err)); }
  }

  async function toggleModel(m: Model) {
    const next = m.status === 'active' ? 'disabled' : 'active';
    try {
      await api(`/admin/models/${m.id}`, { method: 'PATCH', body: { status: next } });
      toast.ok(`Modelo ${m.name}: ${next === 'active' ? 'ativado' : 'desativado'}.`);
      loadTab('models');
    } catch (err) { toast.error(errorMessage(err)); }
  }

  async function saveStyle() {
    if (!editingStyle) return;
    setBusy(true);
    try {
      const body = {
        name: editingStyle.name, category: editingStyle.category, description: editingStyle.description || '',
        promptHint: editingStyle.prompt_hint, isHome: !!editingStyle.is_home, sort: Number(editingStyle.sort) || 100, active: !!editingStyle.active,
      };
      if (!body.name.trim() || !body.category.trim() || !body.promptHint.trim()) throw new Error('Nome, categoria e prompt auxiliar são obrigatórios.');
      await api(`/admin/styles/${editingStyle.id}`, { method: 'PATCH', body });
      toast.ok('Estilo atualizado.');
      setEditingStyle(null);
      loadTab('styles');
    } catch (err) { toast.error(errorMessage(err)); } finally { setBusy(false); }
  }

  async function adjustCredits() {
    if (!creditModal) return;
    const amount = Number(creditAmount);
    if (!Number.isFinite(amount) || amount === 0) { toast.error('Informe uma quantidade diferente de zero (use negativo para debitar).'); return; }
    setBusy(true);
    try {
      await api(`/admin/users/${creditModal.id}/credits`, { method: 'POST', body: { amount: Math.trunc(amount), bucket: creditBucket, note: creditNote || 'Ajuste administrativo' } });
      toast.ok(`Créditos ${amount > 0 ? 'adicionados' : 'debitados'} para ${creditModal.email}.`);
      setCreditModal(null); setCreditAmount(''); setCreditNote('');
      loadTab('users', userQuery);
    } catch (err) { toast.error(errorMessage(err)); } finally { setBusy(false); }
  }

  async function changePlan(target: any, planId: string) {
    try {
      await api(`/admin/users/${target.id}/plan`, { method: 'POST', body: { planId, role: target.role === 'admin' ? 'admin' : 'user' } });
      toast.ok(`Plano de ${target.email} alterado.`);
      loadTab('users', userQuery);
    } catch (err) { toast.error(errorMessage(err)); }
  }

  return (
    <div className="stack">
      <div className="section-head">
        <div>
          <h2>Painel administrativo</h2>
          <p className="muted small">Usuários, créditos, provedores de IA, estilos, tarefas, finanças e registros de auditoria.</p>
        </div>
        <button className="btn btn-sm" onClick={() => loadTab(tab)} disabled={loading}><Icon name="arrowUp" size={14} /> Atualizar</button>
      </div>

      <div className="row wrap" style={{ gap: 6 }}>
        {TABS.map((t) => (
          <button key={t.id} className={`chip${tab === t.id ? ' active' : ''}`} onClick={() => setTab(t.id)}>
            <span className="row" style={{ gap: 6 }}><Icon name={t.icon} size={14} /> {t.label}</span>
          </button>
        ))}
      </div>

      {error ? <ErrorBox message={error} onRetry={() => loadTab(tab)} /> : null}
      {loading ? <div className="row"><Spinner label="Carregando dados..." /></div> : null}

      {tab === 'overview' && overview ? (
        <>
          <div className="grid grid-4">
            {[
              ['Usuários', overview.metrics.totalUsers],
              ['Vídeos gerados (reais)', overview.metrics.totalVideosGenerated],
              ['Tarefas em andamento', overview.metrics.runningTasks],
              ['Tarefas com falha', overview.metrics.failedTasks],
              ['Créditos consumidos', overview.metrics.creditsConsumed],
              ['Assinaturas ativas', overview.metrics.activeSubscriptions],
              ['Receita registrada pelo gateway', brl(overview.metrics.revenueRegistered)],
              ['Custo estimado (US$)', `$${overview.metrics.estimatedCostUsd}`],
            ].map(([label, value]) => (
              <div key={String(label)} className="card">
                <div className="stat-value">{String(value)}</div>
                <div className="stat-label">{String(label)}</div>
              </div>
            ))}
          </div>
          <div className="card">
            <div className="card-title"><Icon name="sparkles" size={17} style={{ color: '#b29bff' }} /> Provedores de geração</div>
            <div className="stack" style={{ gap: 8 }}>
              {overview.providers.map((p) => (
                <div key={p.id} className="row between" style={{ gap: 10, flexWrap: 'wrap' }}>
                  <div>
                    <strong className="small">{p.name}</strong>
                    <div className="tiny muted">{p.requiredEnv ? `Variáveis: ${p.requiredEnv}` : 'Sem variáveis obrigatórias'}</div>
                  </div>
                  <span className="row" style={{ gap: 6 }}>
                    <span className={`badge ${p.configured ? 'ok' : 'warn'}`}>{p.configured ? 'Credencial configurada' : 'Sem credencial'}</span>
                    <StatusBadge status={p.status === 'active' ? 'active' : 'failed'} />
                  </span>
                </div>
              ))}
            </div>
            <p className="tiny muted" style={{ marginTop: 10 }}>Gerações por status: {overview.generationsByStatus.map((g: any) => `${g.status} ${g.c}`).join(' · ') || '—'}</p>
          </div>
        </>
      ) : null}

      {tab === 'users' ? (
        <div className="card">
          <div className="row between" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
            <div className="card-title" style={{ margin: 0 }}><Icon name="users" size={17} style={{ color: '#b29bff' }} /> Contas ({users.length})</div>
            <form className="row" style={{ gap: 6 }} onSubmit={(e) => { e.preventDefault(); loadTab('users', userQuery); }}>
              <input className="input" placeholder="Buscar por e-mail ou nome" value={userQuery} onChange={(e) => setUserQuery(e.target.value)} style={{ minWidth: 220 }} />
              <button className="btn btn-sm" type="submit"><Icon name="search" size={14} /> Buscar</button>
            </form>
          </div>
          {!users.length && !loading ? <p className="small muted">Nenhum usuário encontrado.</p> : null}
          <div className="stack" style={{ gap: 8 }}>
            {users.map((u) => (
              <div key={u.id} className="card flat">
                <div className="row between" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <div style={{ minWidth: 0 }}>
                    <strong className="small">{u.displayName || '—'}</strong> <span className="tiny muted">{u.email}</span>
                    <div className="row wrap" style={{ gap: 6, marginTop: 6 }}>
                      <span className="badge purple">{u.planName}</span>
                      {u.isSpecial ? <span className="badge blue">Especial</span> : null}
                      {u.role === 'admin' ? <span className="badge ok">Administrador</span> : null}
                      <span className="badge">{u.wallet?.unlimited ? 'Créditos ilimitados' : `${u.wallet?.available ?? 0} créditos (${u.wallet?.daily ?? 0} diários / ${u.wallet?.monthly ?? 0} mensais)`}</span>
                      <span className="tiny muted">Criado em {formatDate(u.createdAt)}</span>
                    </div>
                  </div>
                  <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                    <button className="btn btn-sm" onClick={() => { setCreditModal(u); setCreditAmount(''); setCreditNote(''); setCreditBucket('monthly'); }}>
                      <Icon name="bolt" size={14} /> Ajustar créditos
                    </button>
                    {!u.isSpecial ? (
                      <select className="select" style={{ width: 150 }} value={u.planId} onChange={(e) => changePlan(u, e.target.value)} aria-label={`Alterar plano de ${u.email}`}>
                        <option value="free">Teste grátis</option>
                        <option value="start">START</option>
                        <option value="standart">STANDART</option>
                        <option value="premium">PREMIUM</option>
                      </select>
                    ) : <span className="tiny muted">Plano definido pelo servidor</span>}
                  </div>
                </div>
              </div>
            ))}
          </div>
          <p className="tiny muted" style={{ marginTop: 10 }}>Contas administrativas especiais são definidas apenas por configuração segura do servidor e não podem ser concedidas por nenhum administrador pelo painel.</p>
        </div>
      ) : null}

      {tab === 'models' && modelsData ? (
        <>
          <div className="card">
            <div className="card-title"><Icon name="sparkles" size={17} style={{ color: '#b29bff' }} /> Provedores ({modelsData.providers.length})</div>
            <div className="stack" style={{ gap: 8 }}>
              {modelsData.providers.map((p) => (
                <div key={p.id} className="card flat">
                  <div className="row between" style={{ gap: 10, flexWrap: 'wrap' }}>
                    <div style={{ minWidth: 0 }}>
                      <strong className="small">{p.name}</strong> <span className="tiny muted">({p.kind})</span>
                      <div className="tiny muted">Modalidades: {(p.capabilities || []).join(', ') || '—'}</div>
                      <div className="tiny muted">Credencial: {p.configured ? 'configurada no ambiente do servidor' : `ausente (${p.requiredEnv || 'nenhuma'})`}</div>
                    </div>
                    <div className="row" style={{ gap: 6 }}>
                      <span className={`badge ${p.status === 'active' ? 'ok' : 'danger'}`}>{p.status === 'active' ? 'Ativo' : 'Desativado'}</span>
                      <button className="btn btn-sm" onClick={() => toggleProvider(p)}>{p.status === 'active' ? 'Desativar' : 'Ativar'}</button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="card">
            <div className="card-title"><Icon name="video" size={17} style={{ color: '#b29bff' }} /> Modelos ({modelsData.models.length})</div>
            <div className="stack" style={{ gap: 8 }}>
              {modelsData.models.map((m) => (
                <div key={m.id} className="card flat">
                  <div className="row between" style={{ gap: 10, flexWrap: 'wrap' }}>
                    <div style={{ minWidth: 0 }}>
                      <strong className="small">{m.name}</strong> <span className="tiny muted">{m.providerId} · {m.id}</span>
                      <div className="tiny muted" style={{ marginTop: 4 }}>
                        Modalidades: {(m.modalities || []).join(', ') || '—'} · Resoluções: {(m.resolutions || []).join(', ') || '—'} · Duração máx.: {m.maxDurationSec ? formatDuration(m.maxDurationSec) : '—'}
                      </div>
                      <div className="tiny muted">
                        Imagem de referência: {m.supportsReferenceImages ? 'sim' : 'não'} · Vídeo de entrada: {m.supportsVideoInput ? 'sim' : 'não'} · Áudio: {m.supportsAudio ? 'sim' : 'não'} · Custo aprox./5s: US$ {m.estimatedCostUsd5s ?? '—'} · Qualidade: {m.qualityTier || '—'}
                      </div>
                    </div>
                    <div className="row" style={{ gap: 6 }}>
                      <span className={`badge ${m.status === 'active' ? 'ok' : 'danger'}`}>{m.status === 'active' ? 'Ativo' : 'Desativado'}</span>
                      <button className="btn btn-sm" onClick={() => toggleModel(m)}>{m.status === 'active' ? 'Desativar' : 'Ativar'}</button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </>
      ) : null}

      {tab === 'styles' ? (
        <div className="card">
          <div className="row between" style={{ marginBottom: 10 }}>
            <div className="card-title" style={{ margin: 0 }}><Icon name="palette" size={17} style={{ color: '#b29bff' }} /> Estilos visuais ({styles.length})</div>
            <span className="tiny muted">O prompt auxiliar de cada estilo é enviado ao modelo de geração.</span>
          </div>
          <div className="grid grid-2" style={{ gap: 10 }}>
            {styles.map((s) => (
              <div key={s.id} className="card flat">
                <div className="row between" style={{ gap: 8 }}>
                  <div style={{ minWidth: 0 }}>
                    <strong className="small">{s.name}</strong>
                    <div className="tiny muted">{s.category} · <code>{s.id}</code></div>
                  </div>
                  <div className="row" style={{ gap: 6 }}>
                    {s.is_home ? <span className="badge blue">Início</span> : null}
                    <span className={`badge ${s.active ? 'ok' : 'danger'}`}>{s.active ? 'Ativo' : 'Oculto'}</span>
                    <button className="btn btn-ghost btn-sm" onClick={() => setEditingStyle({ ...s })} aria-label={`Editar ${s.name}`}><Icon name="edit" size={14} /></button>
                  </div>
                </div>
                <p className="tiny muted" style={{ marginTop: 6 }}>{s.prompt_hint}</p>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {tab === 'jobs' ? (
        <div className="card">
          <div className="row between" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
            <div className="card-title" style={{ margin: 0 }}><Icon name="film" size={17} style={{ color: '#b29bff' }} /> Tarefas de geração ({jobs.length})</div>
            <select className="select" style={{ width: 190 }} value={jobStatus} onChange={(e) => { setJobStatus(e.target.value); loadTab('jobs', userQuery, e.target.value); }} aria-label="Filtrar por status">
              <option value="">Todos os status</option>
              <option value="queued">Na fila</option>
              <option value="processing">Processando</option>
              <option value="completed">Concluído</option>
              <option value="failed">Falhou</option>
              <option value="canceled">Cancelado</option>
            </select>
          </div>
          {!jobs.length && !loading ? <p className="small muted">Nenhuma tarefa encontrada.</p> : null}
          <div className="stack" style={{ gap: 8 }}>
            {jobs.map((j) => (
              <div key={j.id} className="card flat">
                <div className="row between" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <div style={{ minWidth: 0 }}>
                    <strong className="small">{j.prompt ? j.prompt.slice(0, 90) : j.generation_id}</strong>
                    <div className="tiny muted" style={{ marginTop: 4 }}>
                      {j.mode ? `${j.mode} · ` : ''}{j.model_id || '—'} · {j.resolution?.toUpperCase() || '—'} · {formatDuration(j.duration_sec)} · {j.cost_credits ?? 0} créditos · tentativas {j.attempts ?? 0} · {formatDateTime(j.created_at)}
                    </div>
                    {j.error ? <div className="tiny" style={{ color: 'var(--danger)', marginTop: 4 }}>{j.error}</div> : null}
                  </div>
                  <StatusBadge status={j.status} />
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {tab === 'finance' && finance ? (
        <>
          <div className="card">
            <div className="card-title"><Icon name="card" size={17} style={{ color: '#b29bff' }} /> Gateway de pagamento</div>
            {finance.billing?.configured ? (
              <span className="badge ok">Configurado · {finance.billing.provider}</span>
            ) : (
              <div className="alert warn small">
                <div>
                  <div className="alert-title">Gateway não configurado</div>
                  Nenhuma cobrança real será criada até configurar no servidor: {(finance.billing?.requiredEnv || []).join(', ') || 'variáveis do gateway'}. Nenhum pagamento é simulado.
                </div>
              </div>
            )}
          </div>
          <div className="card">
            <div className="card-title"><Icon name="card" size={17} style={{ color: '#b29bff' }} /> Pagamentos registrados ({finance.payments.length})</div>
            {!finance.payments.length ? <p className="small muted">Nenhum pagamento registrado.</p> : (
              <div className="stack" style={{ gap: 8 }}>
                {finance.payments.map((p) => (
                  <div key={p.id} className="row between card flat" style={{ gap: 8, flexWrap: 'wrap' }}>
                    <div style={{ minWidth: 0 }}>
                      <strong className="small">{p.email || p.user_id}</strong> <span className="tiny muted">{p.provider || '—'} · {p.plan_id || '—'} · {p.created_at ? formatDateTime(p.created_at) : '—'}</span>
                      <div className="tiny muted">ID: {p.id}</div>
                    </div>
                    <div className="row" style={{ gap: 8 }}>
                      <strong className="small">{brl(Number(p.amount) || 0)}</strong>
                      <StatusBadge status={p.status} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="card">
            <div className="card-title"><Icon name="sparkles" size={17} style={{ color: '#b29bff' }} /> Assinaturas ({finance.subscriptions.length})</div>
            {!finance.subscriptions.length ? <p className="small muted">Nenhuma assinatura registrada.</p> : (
              <div className="stack" style={{ gap: 8 }}>
                {finance.subscriptions.map((s) => (
                  <div key={s.id} className="row between card flat" style={{ gap: 8, flexWrap: 'wrap' }}>
                    <div style={{ minWidth: 0 }}>
                      <strong className="small">{s.email || s.user_id}</strong> <span className="tiny muted">{s.plan_id} · início {formatDate(s.created_at)} · período até {formatDate(s.current_period_end)}</span>
                      <div className="tiny muted">{s.provider || '—'}</div>
                    </div>
                    <StatusBadge status={s.status} />
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      ) : null}

      {tab === 'logs' ? (
        <>
          <div className="card">
            <div className="card-title"><Icon name="palette" size={17} style={{ color: '#b29bff' }} /> Relatórios</div>
            {reports ? (
              <div className="stack" style={{ gap: 12 }}>
                <div>
                  <div className="tiny muted" style={{ marginBottom: 4 }}>Créditos por tipo de movimentação</div>
                  <div className="row wrap" style={{ gap: 6 }}>
                    {(reports.creditsByType || []).map((r: any, i: number) => (
                      <span key={i} className="badge">{r.type} · {r.bucket || '—'} · {r.total > 0 ? '+' : ''}{r.total} ({r.c}x)</span>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="tiny muted" style={{ marginBottom: 4 }}>Gerações por modelo</div>
                  {(reports.generationsByModel || []).map((r: any, i: number) => (
                    <div key={i} className="row between tiny" style={{ gap: 8 }}>
                      <span>{r.model_id} · {r.status}</span>
                      <span className="muted">{r.c} vídeos · {r.credits || 0} créditos</span>
                    </div>
                  ))}
                </div>
                <div>
                  <div className="tiny muted" style={{ marginBottom: 4 }}>Últimos dias</div>
                  {(reports.dailyGenerations || []).map((r: any, i: number) => (
                    <div key={i} className="row between tiny" style={{ gap: 8 }}>
                      <span>{r.day}</span>
                      <span className="muted">{r.c} gerações · {r.credits || 0} créditos</span>
                    </div>
                  ))}
                </div>
              </div>
            ) : <p className="small muted">Sem relatórios.</p>}
          </div>
          <div className="card">
            <div className="card-title"><Icon name="clock" size={17} style={{ color: '#b29bff' }} /> Registro de ações administrativas ({logs.length})</div>
            {!logs.length ? <p className="small muted">Nenhuma ação registrada.</p> : (
              <div className="stack" style={{ gap: 6 }}>
                {logs.map((l) => (
                  <div key={l.id} className="row between card flat" style={{ gap: 8, flexWrap: 'wrap' }}>
                    <div style={{ minWidth: 0 }}>
                      <strong className="small">{l.action}</strong> <span className="tiny muted">por {l.actor_email || l.actor_id}</span>
                      {l.target ? <span className="tiny muted"> · alvo {l.target}</span> : null}
                    </div>
                    <span className="tiny muted">{formatDateTime(l.created_at)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      ) : null}

      {editingStyle ? (
        <Modal
          title={`Editar estilo: ${editingStyle.name}`}
          onClose={() => setEditingStyle(null)}
          footer={<>
            <button className="btn" onClick={() => setEditingStyle(null)} disabled={busy}>Cancelar</button>
            <button className="btn btn-primary" onClick={saveStyle} disabled={busy}>{busy ? <Spinner /> : null} Salvar alterações</button>
          </>}
        >
          <div className="stack" style={{ gap: 10 }}>
            <div className="field"><label>Nome</label><input className="input" value={editingStyle.name} onChange={(e) => setEditingStyle({ ...editingStyle, name: e.target.value })} /></div>
            <div className="field"><label>Categoria</label><input className="input" value={editingStyle.category} onChange={(e) => setEditingStyle({ ...editingStyle, category: e.target.value })} /></div>
            <div className="field"><label>Descrição</label><input className="input" value={editingStyle.description || ''} onChange={(e) => setEditingStyle({ ...editingStyle, description: e.target.value })} /></div>
            <div className="field"><label>Prompt auxiliar (enviado ao modelo)</label><textarea className="textarea" rows={3} value={editingStyle.prompt_hint} onChange={(e) => setEditingStyle({ ...editingStyle, prompt_hint: e.target.value })} /></div>
            <div className="row" style={{ gap: 12 }}>
              <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={!!editingStyle.is_home} onChange={(e) => setEditingStyle({ ...editingStyle, is_home: e.target.checked ? 1 : 0 })} /> Mostrar na página inicial</label>
              <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={!!editingStyle.active} onChange={(e) => setEditingStyle({ ...editingStyle, active: e.target.checked ? 1 : 0 })} /> Ativo</label>
              <div className="field" style={{ width: 110 }}><label>Ordem</label><input type="number" className="input" value={editingStyle.sort} onChange={(e) => setEditingStyle({ ...editingStyle, sort: Number(e.target.value) || 0 })} /></div>
            </div>
          </div>
        </Modal>
      ) : null}

      {creditModal ? (
        <Modal
          title={`Ajustar créditos — ${creditModal.email}`}
          onClose={() => setCreditModal(null)}
          footer={<>
            <button className="btn" onClick={() => setCreditModal(null)} disabled={busy}>Cancelar</button>
            <button className="btn btn-primary" onClick={adjustCredits} disabled={busy}>{busy ? <Spinner /> : null} Confirmar ajuste</button>
          </>}
        >
          <div className="stack" style={{ gap: 10 }}>
            <div className="small muted">Saldo atual: {creditModal.wallet?.available ?? 0} créditos ({creditModal.wallet?.daily ?? 0} diários / {creditModal.wallet?.monthly ?? 0} mensais). Use valores negativos para debitar.</div>
            <div className="field"><label>Quantidade de créditos</label><input type="number" className="input" step={1} placeholder="Ex.: 500 ou -100" value={creditAmount} onChange={(e) => setCreditAmount(e.target.value)} /></div>
            <div className="field"><label>Destino</label>
              <select className="select" value={creditBucket} onChange={(e) => setCreditBucket(e.target.value as 'daily' | 'monthly')}>
                <option value="monthly">Créditos mensais</option>
                <option value="daily">Créditos diários (expiram na renovação diária)</option>
              </select>
            </div>
            <div className="field"><label>Motivo (registrado na auditoria)</label><input className="input" maxLength={200} value={creditNote} onChange={(e) => setCreditNote(e.target.value)} placeholder="Ajuste administrativo" /></div>
            <div className="tiny muted">O ajuste nunca pode deixar o saldo negativo; ele fica registrado nas movimentações e no log administrativo.</div>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

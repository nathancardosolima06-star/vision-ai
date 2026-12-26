import React, { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../lib/api';
import { useAuth } from '../state/AuthContext';
import { Icon } from '../components/Icon';
import { Empty, ErrorBox, InfoRow, Spinner } from '../components/ui';
import { formatDate, formatDuration } from '../lib/format';

type Project = { id: string; title: string; styleName?: string | null; createdAt: string; coverUrl?: string | null; status?: string };

export default function Profile() {
  const { user, wallet } = useAuth();
  const [projects, setProjects] = useState<Project[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      try {
        const out = await api<{ projects: Project[] }>('/projects?limit=6');
        setProjects(out.projects || []);
      } catch (err: any) { setError(err?.message || 'Erro ao carregar projetos.'); } finally { setLoading(false); }
    })();
  }, []);

  if (!user) return null;

  return (
    <div className="stack">
      <div className="section-head">
        <div>
          <h2>Meu perfil</h2>
          <p className="muted small">Seus dados de conta, plano, créditos e projetos recentes.</p>
        </div>
        <Link to="/configuracoes" className="btn btn-sm"><Icon name="edit" size={14} /> Editar perfil e preferências</Link>
      </div>

      <div className="profile-grid">
        <div className="card">
          <div className="row" style={{ gap: 14 }}>
            {user.avatarUrl ? (
              <img src={user.avatarUrl} alt="" style={{ width: 72, height: 72, borderRadius: 18, objectFit: 'cover', border: '1px solid var(--border)' }} />
            ) : (
              <div style={{ width: 72, height: 72, borderRadius: 18, background: 'var(--grad-soft)', display: 'grid', placeItems: 'center', fontSize: 28, fontWeight: 700, color: '#cabfff' }}>
                {(user.displayName || user.email || '?').slice(0, 1).toUpperCase()}
              </div>
            )}
            <div style={{ minWidth: 0 }}>
              <h3 style={{ marginBottom: 2 }}>{user.displayName || 'Sem nome definido'}</h3>
              <div className="small muted" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{user.email}</div>
              <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
                <span className="badge purple">{user.planName}</span>
                {user.isSpecial ? <span className="badge blue">Conta administrativa especial</span> : null}
                {user.isAdmin ? <span className="badge ok">Administrador</span> : null}
              </div>
            </div>
          </div>
          <div className="divider" style={{ margin: '16px 0' }} />
          <div className="stack" style={{ gap: 8 }}>
            <InfoRow label="Plano">{user.planName}</InfoRow>
            <InfoRow label="Resolução máxima">{String(user.limits?.maxResolution || '—').toUpperCase()}</InfoRow>
            <InfoRow label="Duração máxima por vídeo">{formatDuration(user.limits?.maxDurationSec || 0)}</InfoRow>
            <InfoRow label="Créditos">{wallet?.unlimited ? 'Ilimitado' : `${wallet?.available ?? 0}`}</InfoRow>
          </div>
        </div>

        <div className="stack">
          <div className="card">
            <div className="card-title"><Icon name="bolt" size={17} style={{ color: '#b29bff' }} /> Saldo e plano</div>
            {!wallet ? <Spinner label="Carregando saldo..." /> : (
              <div className="stack" style={{ gap: 8 }}>
                <InfoRow label="Créditos disponíveis">{wallet.unlimited ? 'Ilimitado' : `${wallet.available}`}</InfoRow>
                {!wallet.unlimited ? <InfoRow label="Diários">{wallet.daily}</InfoRow> : null}
                {!wallet.unlimited ? <InfoRow label="Mensais">{wallet.monthly}</InfoRow> : null}
                <div className="row" style={{ gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
                  <Link to="/creditos" className="btn btn-sm">Ver extrato</Link>
                  <Link to="/planos" className="btn btn-primary btn-sm"><Icon name="card" size={14} /> Planos e assinaturas</Link>
                </div>
              </div>
            )}
          </div>
          <div className="card">
            <div className="card-title"><Icon name="help" size={17} style={{ color: '#b29bff' }} /> Ajuda e atalhos</div>
            <div className="row wrap" style={{ gap: 8 }}>
              <Link to="/criar?mode=text_to_video" className="chip">Texto para vídeo</Link>
              <Link to="/criar?mode=image_to_video" className="chip">Imagem para vídeo</Link>
              <Link to="/criar?mode=video_to_video" className="chip">Vídeo para vídeo</Link>
              <Link to="/editor" className="chip">Editor</Link>
              <Link to="/ajuda" className="chip">Central de ajuda</Link>
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="row between">
          <div className="card-title" style={{ margin: 0 }}><Icon name="folder" size={17} style={{ color: '#b29bff' }} /> Projetos recentes</div>
          <Link to="/projetos" className="btn btn-sm">Ver todos</Link>
        </div>
        {error ? <div style={{ marginTop: 12 }}><ErrorBox message={error} /></div> : null}
        {loading ? <div className="row" style={{ marginTop: 12 }}><Spinner label="Carregando projetos..." /></div> : null}
        {!loading && !error && !projects.length ? (
          <Empty icon="folder" title="Nenhum projeto ainda">
            Crie seu primeiro vídeo para ver seus projetos aqui.
          </Empty>
        ) : null}
        {projects.length ? (
          <div className="grid grid-3" style={{ marginTop: 12 }}>
            {projects.map((p) => (
              <Link key={p.id} to={`/projetos?id=${p.id}`} className="card flat" style={{ textDecoration: 'none' }}>
                <div style={{ fontWeight: 600, fontSize: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.title}</div>
                <div className="tiny muted" style={{ marginTop: 4 }}>{formatDate(p.createdAt)}{p.styleName ? ` · ${p.styleName}` : ''}</div>
              </Link>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

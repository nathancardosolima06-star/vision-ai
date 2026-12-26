import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '../lib/api';
import { useAuth } from '../state/AuthContext';
import { Icon } from '../components/Icon';

// Os 18 estilos em destaque na página inicial (cada um abre a criação com o estilo pré-selecionado).
const HOME_STYLE_IDS = [
  'ultra-realista', 'realismo-cinematografico', 'animacao-3d', 'animacao-2d', 'anime', 'cartoon',
  'animacao-3d-estilizada', 'stop-motion', 'pixel-art', 'fantasia', 'ficcao-cientifica', 'documentario',
  'videogame', 'cyberpunk', 'pintura-artistica', 'claymation', 'minimalista', 'surrealista',
];

const SHORTCUTS = [
  { to: '/texto-para-video', label: 'Texto para vídeo', icon: 'text', desc: 'Descreva a cena e gere o vídeo' },
  { to: '/imagem-para-video', label: 'Imagem para vídeo', icon: 'image', desc: 'Anime uma imagem de referência' },
  { to: '/video-para-video', label: 'Vídeo para vídeo', icon: 'video', desc: 'Transforme um vídeo existente' },
  { to: '/personagens', label: 'Criar personagem', icon: 'users', desc: 'Mantenha a consistência visual' },
  { to: '/editor', label: 'Editar vídeo', icon: 'scissors', desc: 'Corte, cenas, textos e áudio' },
];

export default function Home() {
  const { user, config } = useAuth();
  const navigate = useNavigate();
  const [prompt, setPrompt] = useState('');
  const [styles, setStyles] = useState<any[]>([]);

  useEffect(() => {
    api<{ styles: any[] }>('/styles', { auth: false }).then((r) => setStyles(r.styles || [])).catch(() => {});
  }, []);

  const featured = useMemo(() => {
    const byId = new Map(styles.map((s) => [s.id, s]));
    return HOME_STYLE_IDS.map((id) => byId.get(id)).filter(Boolean).slice(0, 18);
  }, [styles]);

  function start() {
    const q = prompt.trim();
    const dest = `/texto-para-video${q ? `?prompt=${encodeURIComponent(q)}` : ''}`;
    if (user) navigate(dest);
    else navigate(`/entrar?next=${encodeURIComponent(dest)}`);
  }

  return (
    <div className="stack" style={{ gap: 28 }}>
      <section className="hero">
        <div className="row" style={{ gap: 8, marginBottom: 14 }}>
          <span className="badge purple"><Icon name="sparkles" size={13} /> Estúdio audiovisual com IA</span>
          {config?.demoMode ? <span className="badge warn">Modo demonstração — provedor de vídeo não conectado</span> : <span className="badge ok">Geração real ativa</span>}
        </div>
        <h1>Transforme qualquer ideia em um <span className="grad-text">vídeo extraordinário.</span></h1>
        <p className="sub">Descreva sua imaginação, escolha seu estilo e deixe a inteligência artificial dar vida à sua ideia.</p>

        <div className="prompt-box">
          <textarea
            rows={2}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Descreva o vídeo que você deseja criar..."
            aria-label="Descrição do vídeo"
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); start(); } }}
          />
          <button className="btn btn-primary btn-lg" onClick={start}>
            <Icon name="sparkles" size={18} /> CRIAR VÍDEO
          </button>
        </div>

        <div className="row" style={{ marginTop: 14, gap: 8 }}>
          <span className="tiny muted">Exemplo:</span>
          <button
            className="chip"
            onClick={() => setPrompt('Um carro esportivo atravessando uma cidade futurista durante a noite, com iluminação cinematográfica, reflexos nas ruas molhadas e câmera acompanhando o veículo.')}
          >
            Carro esportivo em cidade futurista à noite...
          </button>
        </div>

        <div className="hero-tags">
          {SHORTCUTS.map((s) => {
            const to = user ? s.to : `/entrar?next=${encodeURIComponent(s.to)}`;
            return (
              <Link key={s.to} to={to} className="chip" title={s.desc}>
                <span className="row" style={{ gap: 6 }}><Icon name={s.icon} size={14} /> {s.label}</span>
              </Link>
            );
          })}
        </div>
      </section>

      {!user ? (
        <section className="card" style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' }}>
          <div>
            <div className="card-title" style={{ marginBottom: 4 }}>Comece grátis hoje</div>
            <div className="muted small">Teste grátis por 10 dias com 75 créditos diários (não acumulativos), até 720p e 30 segundos por vídeo.</div>
          </div>
          <div className="row">
            <Link to="/cadastro" className="btn btn-primary">Criar conta grátis</Link>
            <Link to="/planos" className="btn">Ver planos</Link>
          </div>
        </section>
      ) : null}

      {config?.demoMode ? (
        <section className="alert warn">
          <Icon name="alert" size={18} style={{ color: 'var(--warn)', flex: 'none', marginTop: 1 }} />
          <div>
            <div className="alert-title">Modo demonstração — geração real ainda não disponível</div>
            <div>
              A plataforma está totalmente funcional para navegação, estilos, personagens, projetos, editor, planos e créditos.
              Para gerar vídeos reais é preciso conectar um provedor ({config?.generation?.providers?.map((p: any) => `${p.name}: ${(p.requiredEnv || []).join(' ou ')}`).join(' · ') || 'OPENAI_API_KEY ou FAL_KEY'}) nas variáveis de ambiente do servidor.
              Nenhum crédito é descontado enquanto a geração real não estiver conectada.
            </div>
          </div>
        </section>
      ) : null}

      <section>
        <div className="section-head">
          <div>
            <h2>Explore possibilidades</h2>
            <p className="muted small">Escolha um estilo visual e vá direto para a criação com ele já selecionado.</p>
          </div>
          <Link to="/estilos" className="btn btn-sm">Ver biblioteca completa <Icon name="chevron" size={14} /></Link>
        </div>
        {featured.length === 0 ? (
          <div className="style-grid">
            {Array.from({ length: 8 }).map((_, i) => <div key={i} className="skeleton" style={{ aspectRatio: '5 / 4' }} />)}
          </div>
        ) : (
          <div className="style-grid">
            {featured.map((s) => {
              const dest = `/texto-para-video?style=${encodeURIComponent(s.id)}`;
              const to = user ? dest : `/entrar?next=${encodeURIComponent(dest)}`;
              return (
                <Link key={s.id} to={to} className="style-card" title={s.description || s.name}>
                  <img className="thumb" loading="lazy" src={s.imageUrl || `/api/styles/${encodeURIComponent(s.id)}/art.svg`} alt={`Estilo ${s.name}`} />
                  <div className="meta">
                    <div className="name">{s.name}</div>
                    <div className="cat">{s.category}</div>
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </section>

      <section className="grid grid-3">
        {[
          { icon: 'film', title: 'Geração real e assíncrona', text: 'Fila de tarefas com acompanhamento de status, sem progresso inventado e com estorno automático em caso de falha.' },
          { icon: 'bolt', title: 'Créditos transparentes', text: 'Créditos diários e mensais separados, custo exibido antes de gerar e ordem de consumo sempre decidida no servidor.' },
          { icon: 'shield', title: 'Projetos privados', text: 'Cada conta acessa apenas seus próprios projetos, arquivos, personagens e histórico, com URLs assinadas.' },
        ].map((f) => (
          <div key={f.title} className="card flat">
            <div className="card-title"><Icon name={f.icon} size={18} style={{ color: '#b29bff' }} /> {f.title}</div>
            <p className="muted small">{f.text}</p>
          </div>
        ))}
      </section>
    </div>
  );
}

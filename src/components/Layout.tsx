import React, { useEffect, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router';
import { useAuth } from '../state/AuthContext';
import { Icon, LogoMark } from './Icon';
import { useToast } from './Toast';
import { ConfirmModal } from './ui';

type NavDef = { to: string; label: string; icon: string; auth?: boolean };

export const PRIMARY_NAV: NavDef[] = [
  { to: '/', label: 'Início', icon: 'home' },
  { to: '/criar', label: 'Criar vídeo', icon: 'wand', auth: true },
  { to: '/texto-para-video', label: 'Texto para vídeo', icon: 'text', auth: true },
  { to: '/imagem-para-video', label: 'Imagem para vídeo', icon: 'image', auth: true },
  { to: '/video-para-video', label: 'Vídeo para vídeo', icon: 'video', auth: true },
  { to: '/editor', label: 'Editor', icon: 'scissors', auth: true },
  { to: '/projetos', label: 'Meus projetos', icon: 'folder', auth: true },
  { to: '/personagens', label: 'Personagens', icon: 'users', auth: true },
  { to: '/estilos', label: 'Explorar estilos', icon: 'palette' },
  { to: '/configuracoes', label: 'Configurações', icon: 'settings', auth: true },
];

const TITLES: Record<string, string> = {
  '/': 'Início',
  '/criar': 'Criar vídeo',
  '/texto-para-video': 'Texto para vídeo',
  '/imagem-para-video': 'Imagem para vídeo',
  '/video-para-video': 'Vídeo para vídeo',
  '/editor': 'Editor de vídeos',
  '/projetos': 'Meus projetos',
  '/personagens': 'Personagens',
  '/estilos': 'Explorar estilos',
  '/configuracoes': 'Configurações',
  '/creditos': 'Saldo de créditos',
  '/planos': 'Planos e assinaturas',
  '/perfil': 'Perfil',
  '/ajuda': 'Central de ajuda',
  '/admin': 'Painel administrativo',
};

export function Layout({ children }: { children: React.ReactNode }) {
  const { user, wallet, signOut } = useAuth();
  const toast = useToast();
  const location = useLocation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [confirmExit, setConfirmExit] = useState(false);

  useEffect(() => { setOpen(false); }, [location.pathname]);
  useEffect(() => { document.body.style.overflow = open ? 'hidden' : ''; return () => { document.body.style.overflow = ''; }; }, [open]);

  const title = TITLES[location.pathname] || 'VISIONAI';

  const Nav = ({ item }: { item: NavDef }) => (
    <NavLink to={item.to} end={item.to === '/'} className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}>
      <span className="ico"><Icon name={item.icon} size={19} /></span>
      {item.label}
    </NavLink>
  );

  return (
    <div className="app-shell">
      {open ? <div className="backdrop-mobile" onClick={() => setOpen(false)} /> : null}
      <aside className={`sidebar${open ? ' open' : ''}`} aria-label="Navegação principal">
        <Link to="/" className="brand" style={{ textDecoration: 'none' }}>
          <LogoMark size={38} />
          <div>
            <div className="brand-name">VISIONAI</div>
            <span className="brand-tag">Sua imaginação. Nosso universo.</span>
          </div>
        </Link>

        <div className="nav-group-label">Estúdio</div>
        {PRIMARY_NAV.map((item) => {
          if (item.auth && !user) {
            return (
              <Link key={item.to} to={`/entrar?next=${encodeURIComponent(item.to)}`} className="nav-item" title="Entre para acessar">
                <span className="ico"><Icon name={item.icon} size={19} /></span>{item.label}
              </Link>
            );
          }
          return <Nav key={item.to} item={item} />;
        })}

        {user?.isAdmin ? (
          <>
            <div className="nav-group-label">Administração</div>
            <Nav item={{ to: '/admin', label: 'Painel administrativo', icon: 'shield' }} />
          </>
        ) : null}

        <div className="sidebar-foot">
          {user ? (
            <>
              <div className="nav-item" aria-label="Perfil">
                <Link to="/perfil" className="row grow" style={{ gap: 10, minWidth: 0 }}>
                  {user.avatarUrl ? (
                    <img src={user.avatarUrl} alt="" style={{ width: 34, height: 34, borderRadius: '50%', objectFit: 'cover', border: '1px solid var(--border)' }} />
                  ) : (
                    <span style={{ width: 34, height: 34, borderRadius: '50%', background: 'var(--grad-soft)', display: 'grid', placeItems: 'center', fontWeight: 700, flex: 'none', color: '#cabfff' }}>
                      {(user.displayName || user.email || '?').slice(0, 1).toUpperCase()}
                    </span>
                  )}
                  <span style={{ minWidth: 0 }}>
                    <span className="name" style={{ display: 'block', fontWeight: 600, fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{user.displayName || 'Perfil'}</span>
                    <span className="tiny muted" style={{ display: 'block' }}>Perfil</span>
                  </span>
                </Link>
              </div>
              <Link to="/planos" className="nav-item">
                <span className="ico"><Icon name="card" size={19} /></span>
                <span className="grow">Plano atual</span>
                <span className="badge purple">{user.planName}</span>
              </Link>
              <Link to="/creditos" className="nav-item">
                <span className="ico"><Icon name="bolt" size={19} /></span>
                <span className="grow">Saldo de créditos</span>
                <span className={`credits-pill${wallet?.unlimited ? ' special' : ''}`} style={{ marginTop: 0, fontSize: 12 }}>
                  {wallet ? (wallet.unlimited ? 'Ilimitado' : `${wallet.available}`) : '—'}
                </span>
              </Link>
              <Link to="/ajuda" className="nav-item">
                <span className="ico"><Icon name="help" size={19} /></span>Ajuda
              </Link>
              <button className="nav-item" style={{ background: 'transparent', width: '100%', textAlign: 'left' }} onClick={() => setConfirmExit(true)}>
                <span className="ico"><Icon name="logout" size={19} /></span>Sair da conta
              </button>
            </>
          ) : (
            <>
              <Link to="/entrar" className="btn btn-primary btn-block">Entrar</Link>
              <Link to="/cadastro" className="btn btn-block">Criar conta grátis</Link>
              <Link to="/ajuda" className="nav-item"><span className="ico"><Icon name="help" size={19} /></span>Ajuda</Link>
            </>
          )}
        </div>
      </aside>

      <div className="main-col">
        <header className="topbar">
          <button className="btn btn-ghost btn-sm menu-btn" onClick={() => setOpen(true)} aria-label="Abrir menu"><Icon name="menu" /></button>
          <div className="topbar-title">{title}</div>
          <div className="topbar-right">
            {!user ? (
              <Link to="/entrar" className="btn btn-sm btn-primary">Entrar</Link>
            ) : (
              <>
                {wallet?.unlimited ? (
                  <span className="credits-pill special" title="Benefício administrativo especial"><Icon name="sparkles" size={14} /> Créditos ilimitados</span>
                ) : wallet ? (
                  <Link to="/creditos" className="credits-pill" title={`Diários ${wallet.daily} · Mensais ${wallet.monthly}`}>
                    <Icon name="bolt" size={14} /> {wallet.available} créditos
                  </Link>
                ) : null}
                <Link to="/criar" className="btn btn-sm btn-primary"><Icon name="plus" size={15} /> Criar vídeo</Link>
              </>
            )}
          </div>
        </header>
        <main className="content">{children}</main>
      </div>

      {confirmExit ? (
        <ConfirmModal
          title="Sair da conta"
          message="Você será desconectado neste navegador. Seus projetos e vídeos permanecem salvos na sua conta."
          confirmLabel="Sair da conta"
          onClose={() => setConfirmExit(false)}
          onConfirm={() => {
            setConfirmExit(false);
            signOut();
            toast.ok('Sessão encerrada com segurança.');
            navigate('/');
          }}
        />
      ) : null}
    </div>
  );
}

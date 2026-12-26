import React, { useEffect } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router';
import { Layout } from './components/Layout';
import { ToastProvider } from './components/Toast';
import { Empty, Spinner } from './components/ui';
import { useAuth } from './state/AuthContext';
import Home from './pages/Home';
import Login from './pages/Login';
import Create from './pages/Create';
import Projects from './pages/Projects';
import Styles from './pages/Styles';
import Characters from './pages/Characters';
import Editor from './pages/Editor';
import Settings from './pages/Settings';
import Credits from './pages/Credits';
import Plans from './pages/Plans';
import Profile from './pages/Profile';
import Help from './pages/Help';
import Admin from './pages/Admin';

function RequireAuth({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) {
    return <div className="row" style={{ padding: 40 }}><Spinner label="Verificando sua sessão..." /></div>;
  }
  if (!user) {
    const next = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/entrar?next=${next}`} replace />;
  }
  return <>{children}</>;
}

function NotFound() {
  return (
    <Empty icon="help" title="Página não encontrada">
      O endereço que você abriu não existe na VisionAI.
    </Empty>
  );
}

function ScrollToTop() {
  const location = useLocation();
  useEffect(() => { window.scrollTo(0, 0); }, [location.pathname]);
  return null;
}

function SessionExpiredBanner() {
  const { sessionExpired, clearSessionExpired } = useAuth();
  if (!sessionExpired) return null;
  return (
    <div className="alert warn" style={{ marginBottom: 14 }}>
      <div className="grow">
        <div className="alert-title">Sua sessão expirou</div>
        Por segurança, entre novamente para continuar de onde parou.
      </div>
      <button className="btn btn-sm" onClick={clearSessionExpired}>Entendi</button>
    </div>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <ScrollToTop />
      <Layout>
        <SessionExpiredBanner />
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/entrar" element={<Login mode="login" />} />
          <Route path="/cadastro" element={<Login mode="register" />} />
          <Route path="/recuperar-senha" element={<Login mode="forgot" />} />
          <Route path="/redefinir-senha" element={<Login mode="reset" />} />
          <Route path="/estilos" element={<Styles />} />
          <Route path="/ajuda" element={<Help />} />
          <Route path="/planos" element={<Plans />} />

          <Route path="/criar" element={<RequireAuth><Create /></RequireAuth>} />
          <Route path="/texto-para-video" element={<RequireAuth><Create mode="text_to_video" /></RequireAuth>} />
          <Route path="/imagem-para-video" element={<RequireAuth><Create mode="image_to_video" /></RequireAuth>} />
          <Route path="/video-para-video" element={<RequireAuth><Create mode="video_to_video" /></RequireAuth>} />
          <Route path="/editor" element={<RequireAuth><Editor /></RequireAuth>} />
          <Route path="/projetos" element={<RequireAuth><Projects /></RequireAuth>} />
          <Route path="/personagens" element={<RequireAuth><Characters /></RequireAuth>} />
          <Route path="/configuracoes" element={<RequireAuth><Settings /></RequireAuth>} />
          <Route path="/perfil" element={<RequireAuth><Profile /></RequireAuth>} />
          <Route path="/creditos" element={<RequireAuth><Credits /></RequireAuth>} />
          <Route path="/admin" element={<RequireAuth><Admin /></RequireAuth>} />
          <Route path="/uploads" element={<RequireAuth><Projects /></RequireAuth>} />

          <Route path="*" element={<NotFound />} />
        </Routes>
      </Layout>
    </ToastProvider>
  );
}

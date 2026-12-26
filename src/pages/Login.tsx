import React, { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../state/AuthContext';
import { LogoMark } from '../components/Icon';
import { Spinner, errorMessage } from '../components/ui';

export function AuthVisual() {
  return (
    <div className="auth-visual">
      <div>
        <Link to="/" className="brand" style={{ padding: 0 }}>
          <LogoMark size={40} />
          <div>
            <div className="brand-name">VISIONAI</div>
            <span className="brand-tag">Sua imaginação. Nosso universo.</span>
          </div>
        </Link>
        <h1>Transforme <span className="grad-text">ideias</span> em vídeos extraordinários.</h1>
        <p className="muted" style={{ marginTop: 16, maxWidth: 480, fontSize: 16 }}>
          Estúdio audiovisual com inteligência artificial: texto, imagem e vídeo em produções cinematográficas,
          com créditos honestos, projetos salvos e controle total das suas criações.
        </p>
        <div className="row" style={{ marginTop: 26, gap: 8 }}>
          <span className="badge purple">Texto para vídeo</span>
          <span className="badge blue">Imagem para vídeo</span>
          <span className="badge purple">Vídeo para vídeo</span>
          <span className="badge">Editor real</span>
          <span className="badge">Personagens</span>
        </div>
      </div>
      <div className="muted small">Moeda: Real brasileiro (BRL) · Fuso: America/Sao_Paulo · Interface em Português</div>
    </div>
  );
}

export default function Login() {
  const { signIn } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = params.get('next') || '/';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const out = await api<{ token: string }>('/auth/login', { method: 'POST', body: { email, password }, auth: false });
      await signIn(out.token);
      navigate(next.startsWith('/') ? next : '/', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-wrap">
      <AuthVisual />
      <div className="auth-form-side">
        <form className="auth-card col" onSubmit={submit}>
          <div>
            <h2>Entrar na VisionAI</h2>
            <p className="muted small">Use seu e-mail e senha para acessar o estúdio.</p>
          </div>
          {error ? <div className="alert danger">{error}</div> : null}
          <div className="field">
            <label htmlFor="login-email">E-mail</label>
            <input id="login-email" className="input" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="voce@exemplo.com" />
          </div>
          <div className="field">
            <label htmlFor="login-pass">Senha</label>
            <input id="login-pass" className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Sua senha" />
          </div>
          {params.get('reset') === '1' ? <div className="alert ok">Senha redefinida. Faça login com a nova senha.</div> : null}
          <button className="btn btn-primary btn-block btn-lg" type="submit" disabled={busy}>
            {busy ? <Spinner /> : null} Entrar
          </button>
          <div className="row between small">
            <Link to="/recuperar-senha" className="muted" style={{ textDecoration: 'underline' }}>Esqueci minha senha</Link>
            <Link to={`/cadastro${next && next !== '/' ? `?next=${encodeURIComponent(next)}` : ''}`} style={{ color: '#b8a4ff', fontWeight: 600 }}>Criar conta grátis</Link>
          </div>
        </form>
      </div>
    </div>
  );
}

export function Register() {
  const { signIn } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = params.get('next') || '/';
  const [form, setForm] = useState({ displayName: '', email: '', password: '', confirm: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (form.password.length < 8) { setError('A senha deve ter no mínimo 8 caracteres.'); return; }
    if (form.password !== form.confirm) { setError('As duas senhas não coincidem.'); return; }
    setBusy(true);
    try {
      const out = await api<{ token: string }>('/auth/register', {
        method: 'POST',
        body: { email: form.email, password: form.password, displayName: form.displayName },
        auth: false,
      });
      await signIn(out.token);
      navigate(next.startsWith('/') ? next : '/', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-wrap">
      <AuthVisual />
      <div className="auth-form-side">
        <form className="auth-card col" onSubmit={submit}>
          <div>
            <h2>Criar sua conta</h2>
            <p className="muted small">Teste grátis: 10 dias, 75 créditos diários, até 720p e 30 segundos por vídeo.</p>
          </div>
          {error ? <div className="alert danger">{error}</div> : null}
          <div className="field">
            <label htmlFor="reg-name">Nome de exibição</label>
            <input id="reg-name" className="input" required maxLength={60} value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} placeholder="Como você quer ser chamado" />
          </div>
          <div className="field">
            <label htmlFor="reg-email">E-mail</label>
            <input id="reg-email" className="input" type="email" autoComplete="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="voce@exemplo.com" />
          </div>
          <div className="field">
            <label htmlFor="reg-pass">Senha (mín. 8 caracteres)</label>
            <input id="reg-pass" className="input" type="password" autoComplete="new-password" required minLength={8} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="reg-confirm">Confirmar senha</label>
            <input id="reg-confirm" className="input" type="password" autoComplete="new-password" required value={form.confirm} onChange={(e) => setForm({ ...form, confirm: e.target.value })} />
          </div>
          <button className="btn btn-primary btn-block btn-lg" type="submit" disabled={busy}>
            {busy ? <Spinner /> : null} Criar conta grátis
          </button>
          <div className="small muted">Já tem uma conta? <Link to="/entrar" style={{ color: '#b8a4ff', fontWeight: 600 }}>Entrar</Link></div>
          <div className="auth-legal">
            Ao criar sua conta você concorda em não gerar conteúdo ilegal, sexual envolvendo menores, violência gráfica
            ou uso não autorizado de identidade de pessoas, respeitando direitos autorais e as políticas dos provedores.
          </div>
        </form>
      </div>
    </div>
  );
}

export function ForgotPassword() {
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [token, setToken] = useState('');
  const [password, setPassword] = useState('');
  const [stage, setStage] = useState<'request' | 'reset'>('request');
  const [link, setLink] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function request(e: React.FormEvent) {
    e.preventDefault();
    setError(''); setBusy(true); setMsg('');
    try {
      const out = await api<any>('/auth/forgot-password', { method: 'POST', body: { email }, auth: false });
      setMsg(out.message || 'Se o e-mail estiver cadastrado, enviaremos as instruções de recuperação.');
      // Quando o servidor não tem e-mail externo configurado, ele retorna o link/token de redefinição
      // diretamente para o próprio usuário autenticado pelo e-mail informado.
      if (out.resetUrl) {
        setLink(out.resetUrl);
        const t = new URL(out.resetUrl, window.location.origin).searchParams.get('token') || '';
        setToken(t);
      } else if (out.devToken) {
        setToken(out.devToken);
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally { setBusy(false); }
  }

  async function reset(e: React.FormEvent) {
    e.preventDefault();
    setError(''); setBusy(true);
    try {
      await api('/auth/reset-password', { method: 'POST', body: { token, password }, auth: false });
      navigate('/entrar?reset=1');
    } catch (err) {
      setError(errorMessage(err));
    } finally { setBusy(false); }
  }

  return (
    <div className="auth-wrap">
      <AuthVisual />
      <div className="auth-form-side">
        <div className="auth-card col">
          <div>
            <h2>Recuperar senha</h2>
            <p className="muted small">Informe o e-mail cadastrado para receber as instruções de redefinição.</p>
          </div>
          {error ? <div className="alert danger">{error}</div> : null}
          {msg ? <div className="alert info">{msg}</div> : null}
          {stage === 'request' ? (
            <form className="col" onSubmit={request}>
              <div className="field">
                <label htmlFor="fp-email">E-mail</label>
                <input id="fp-email" className="input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="voce@exemplo.com" />
              </div>
              <button className="btn btn-primary btn-block" disabled={busy}>{busy ? <Spinner /> : null} Enviar instruções</button>
              {link ? (
                <div className="alert info">
                  <div>
                    <div className="alert-title">Link de redefinição gerado</div>
                    <div className="small">Abra o link abaixo para definir uma nova senha. Ele expira em 30 minutos e só pode ser usado uma vez.</div>
                    <a href={link} className="btn btn-sm btn-primary" style={{ marginTop: 10 }} onClick={(e) => { e.preventDefault(); setStage('reset'); }}>Definir nova senha</a>
                  </div>
                </div>
              ) : null}
              {token && !link ? <button type="button" className="btn btn-block" onClick={() => setStage('reset')}>Já tenho o código de redefinição</button> : null}
            </form>
          ) : (
            <form className="col" onSubmit={reset}>
              <div className="field">
                <label htmlFor="fp-token">Código de redefinição</label>
                <input id="fp-token" className="input" required value={token} onChange={(e) => setToken(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="fp-pass">Nova senha (mín. 8 caracteres)</label>
                <input id="fp-pass" className="input" type="password" minLength={8} required autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
              </div>
              <button className="btn btn-primary btn-block" disabled={busy}>{busy ? <Spinner /> : null} Redefinir senha</button>
            </form>
          )}
          <Link to="/entrar" className="small muted" style={{ textDecoration: 'underline' }}>Voltar para o login</Link>
        </div>
      </div>
    </div>
  );
}

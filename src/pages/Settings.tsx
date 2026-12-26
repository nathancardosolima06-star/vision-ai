import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, uploadWithProgress } from '../lib/api';
import { useAuth } from '../state/AuthContext';
import { useToast } from '../components/Toast';
import { Icon } from '../components/Icon';
import { ConfirmModal, ErrorBox, Spinner, errorMessage } from '../components/ui';
import { formatDateTime } from '../lib/format';

type SettingsShape = {
  theme?: string; language?: string;
  notifyGeneration?: boolean; notifyBilling?: boolean; notifyNews?: boolean;
  defaultModelId?: string | null; defaultResolution?: string | null; defaultStyleId?: string | null;
  privacyShareAnalytics?: boolean;
};

export default function Settings() {
  const { user, settings, refresh, setSettings, logout } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();

  const [form, setForm] = useState<SettingsShape>({
    theme: 'dark', language: 'pt-BR', notifyGeneration: true, notifyBilling: true, notifyNews: false,
    defaultModelId: null, defaultResolution: null, defaultStyleId: null, privacyShareAnalytics: false,
  });
  const [displayName, setDisplayName] = useState(user?.displayName || '');
  const [models, setModels] = useState<any[]>([]);
  const [styles, setStyles] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [deleteAsk, setDeleteAsk] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const fileInput = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    (async () => {
      setLoading(true); setError('');
      try {
        const [s, m, st] = await Promise.all([
          api<{ settings: SettingsShape }>('/settings'),
          api<{ models: any[] }>('/models').catch(() => ({ models: [] })),
          api<{ styles: any[] }>('/styles').catch(() => ({ styles: [] })),
        ]);
        setForm({ ...form, ...(s.settings || {}) });
        setModels(m.models || []);
        setStyles(st.styles || []);
      } catch (err) { setError(errorMessage(err)); } finally { setLoading(false); }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { if (settings) setForm((prev) => ({ ...prev, ...(settings as SettingsShape) })); }, [settings]);
  useEffect(() => { if (user) setDisplayName(user.displayName || ''); }, [user]);

  async function save(patch?: Partial<SettingsShape> & { displayName?: string; avatarAssetId?: string | null }) {
    setSaving(true);
    try {
      const body = { ...form, ...(patch || {}), displayName: patch?.displayName !== undefined ? patch.displayName : displayName };
      const out = await api<{ settings: SettingsShape; user: any }>('/settings', { method: 'PATCH', body });
      setForm({ ...form, ...(out.settings || {}) });
      if (out.settings) setSettings(out.settings);
      await refresh();
      toast.ok('Configurações salvas.');
    } catch (err) { toast.error(errorMessage(err)); } finally { setSaving(false); }
  }

  async function uploadAvatar(files: FileList | null) {
    const file = files?.[0];
    if (!file) return;
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (!['png', 'jpg', 'jpeg', 'webp'].includes(ext)) { toast.error('Use uma imagem PNG, JPG, JPEG ou WEBP.'); return; }
    setUploading(true);
    try {
      const out = await uploadWithProgress(file, () => {});
      if (out.asset?.kind !== 'image') { toast.error('Envie uma imagem para a foto de perfil.'); return; }
      await api('/profile', { method: 'PATCH', body: { avatarAssetId: out.asset.id } });
      await refresh();
      toast.ok('Foto de perfil atualizada.');
    } catch (err) { toast.error(errorMessage(err)); } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  }

  async function removeAvatar() {
    try {
      await api('/profile', { method: 'PATCH', body: { avatarAssetId: null } });
      await refresh();
      toast.ok('Foto de perfil removida.');
    } catch (err) { toast.error(errorMessage(err)); }
  }

  async function deleteAccount() {
    if (deleteConfirmText.trim().toUpperCase() !== 'EXCLUIR') { toast.error('Digite EXCLUIR para confirmar.'); return; }
    setDeleteBusy(true);
    try {
      await api('/auth/delete-account', { method: 'POST', body: { confirm: 'EXCLUIR' } });
      toast.ok('Sua conta e seus dados pessoais foram excluídos.');
      setDeleteAsk(false);
      logout();
      navigate('/');
    } catch (err) { toast.error(errorMessage(err)); } finally { setDeleteBusy(false); }
  }

  return (
    <div className="stack">
      <div className="section-head">
        <div>
          <h2>Configurações</h2>
          <p className="muted small">Perfil, aparência, preferências de geração, privacidade e dados pessoais.</p>
        </div>
      </div>

      {error ? <ErrorBox message={error} onRetry={() => location.reload()} /> : null}
      {loading ? <div className="row"><Spinner label="Carregando configurações..." /></div> : null}

      {!loading ? (
        <>
          <div className="card">
            <div className="card-title"><Icon name="user" size={16} style={{ color: '#b29bff' }} /> Perfil</div>
            <div className="row" style={{ gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
              {user?.avatarUrl
                ? <img src={user.avatarUrl} alt="Foto de perfil" style={{ width: 72, height: 72, borderRadius: '50%', objectFit: 'cover', border: '2px solid #3a2f66' }} />
                : <div className="avatar" style={{ width: 72, height: 72, fontSize: 26 }}>{(user?.displayName || user?.email || 'V')[0].toUpperCase()}</div>}
              <div className="stack" style={{ gap: 8 }}>
                <div className="row">
                  <button className="btn btn-sm" onClick={() => fileInput.current?.click()} disabled={uploading}>
                    {uploading ? <Spinner /> : <Icon name="upload" size={14} />} Enviar foto
                  </button>
                  {user?.avatarUrl ? <button className="btn btn-sm" onClick={removeAvatar}>Remover foto</button> : null}
                </div>
                <span className="tiny muted">PNG, JPG, JPEG ou WEBP. Armazenada de forma privada na sua conta.</span>
                <input ref={fileInput} type="file" hidden accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp" onChange={(e) => uploadAvatar(e.target.files)} />
              </div>
            </div>
            <div className="grid grid-2" style={{ marginTop: 14 }}>
              <div className="field">
                <label htmlFor="st-name">Nome de exibição</label>
                <input id="st-name" className="input" maxLength={80} value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="st-email">E-mail da conta</label>
                <input id="st-email" className="input" value={user?.email || ''} disabled readOnly />
              </div>
            </div>
            <div className="row">
              <button className="btn btn-primary" disabled={saving} onClick={() => save({ displayName: displayName.trim() || undefined })}>{saving ? <Spinner /> : null} Salvar perfil</button>
            </div>
          </div>

          <div className="card">
            <div className="card-title"><Icon name="settings" size={16} style={{ color: '#b29bff' }} /> Aparência e idioma</div>
            <div className="grid grid-2">
              <div className="field">
                <label htmlFor="st-theme">Tema</label>
                <select id="st-theme" className="select" value={form.theme || 'dark'} onChange={(e) => setForm({ ...form, theme: e.target.value })}>
                  <option value="dark">Escuro (padrão VISIONAI)</option>
                  <option value="midnight">Meia-noite profundo</option>
                </select>
                <span className="tiny muted">O modo escuro é o padrão da VisionAI.</span>
              </div>
              <div className="field">
                <label htmlFor="st-lang">Idioma</label>
                <select id="st-lang" className="select" value={form.language || 'pt-BR'} onChange={(e) => setForm({ ...form, language: e.target.value })}>
                  <option value="pt-BR">Português (Brasil)</option>
                  <option value="en-US">English (US)</option>
                </select>
              </div>
            </div>
          </div>

          <div className="card">
            <div className="card-title"><Icon name="sparkles" size={16} style={{ color: '#b29bff' }} /> Preferências de geração</div>
            <div className="grid grid-3">
              <div className="field">
                <label htmlFor="st-model">Modelo padrão</label>
                <select id="st-model" className="select" value={form.defaultModelId || ''} onChange={(e) => setForm({ ...form, defaultModelId: e.target.value || null })}>
                  <option value="">Automático (melhor modelo disponível)</option>
                  {(models || []).map((m) => <option key={m.id} value={m.id}>{m.name}{m.available ? '' : ' (sem chave configurada)'}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="st-res">Resolução padrão</label>
                <select id="st-res" className="select" value={form.defaultResolution || ''} onChange={(e) => setForm({ ...form, defaultResolution: e.target.value || null })}>
                  <option value="">Seguir o plano</option>
                  <option value="720p">720p</option>
                  <option value="1080p">1080p</option>
                  <option value="2k">2K</option>
                  <option value="4k">4K</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="st-style">Estilo padrão</label>
                <select id="st-style" className="select" value={form.defaultStyleId || ''} onChange={(e) => setForm({ ...form, defaultStyleId: e.target.value || null })}>
                  <option value="">Nenhum</option>
                  {(styles || []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </div>
            </div>
            <span className="tiny muted">Os limites efetivos do seu plano continuam sendo aplicados no servidor.</span>
          </div>

          <div className="card">
            <div className="card-title"><Icon name="alert" size={16} style={{ color: '#b29bff' }} /> Notificações</div>
            <div className="stack" style={{ gap: 6 }}>
              <label className="check-row">
                <input type="checkbox" checked={!!form.notifyGeneration} onChange={(e) => setForm({ ...form, notifyGeneration: e.target.checked })} />
                <span>Receber avisos quando uma geração terminar ou falhar</span>
              </label>
              <label className="check-row">
                <input type="checkbox" checked={!!form.notifyBilling} onChange={(e) => setForm({ ...form, notifyBilling: e.target.checked })} />
                <span>Receber avisos sobre pagamentos, renovações e créditos</span>
              </label>
              <label className="check-row">
                <input type="checkbox" checked={!!form.notifyNews} onChange={(e) => setForm({ ...form, notifyNews: e.target.checked })} />
                <span>Novidades e recursos da plataforma</span>
              </label>
            </div>
          </div>

          <div className="card">
            <div className="card-title"><Icon name="shield" size={16} style={{ color: '#b29bff' }} /> Privacidade</div>
            <label className="check-row">
              <input type="checkbox" checked={!!form.privacyShareAnalytics} onChange={(e) => setForm({ ...form, privacyShareAnalytics: e.target.checked })} />
              <span>Permitir dados de uso agregados para melhorar a plataforma (opcional)</span>
            </label>
            <p className="tiny muted" style={{ marginTop: 6 }}>Projetos, vídeos, uploads e personagens são sempre privados e acessíveis apenas pela sua conta.</p>
            <div className="row" style={{ marginTop: 10 }}>
              <button className="btn btn-primary" disabled={saving} onClick={() => save()}>{saving ? <Spinner /> : null} Salvar configurações</button>
            </div>
          </div>

          <div className="card">
            <div className="card-title"><Icon name="download" size={16} style={{ color: '#b29bff' }} /> Dados pessoais e exclusão da conta</div>
            <p className="small muted">
              Você pode consultar seus dados pessoais e solicitar a exclusão da conta. Ao excluir, seus projetos, vídeos, uploads, personagens,
              histórico de créditos e assinaturas ativa são removidos, e os dados bancários de cobrança ficam no gateway.
            </p>
            <div className="row" style={{ marginTop: 10, flexWrap: 'wrap' }}>
              <Link to="/perfil" className="btn btn-sm"><Icon name="user" size={14} /> Consultar meus dados pessoais</Link>
              <button className="btn btn-sm btn-danger" onClick={() => setDeleteAsk(true)}><Icon name="trash" size={14} /> Solicitar exclusão da conta</button>
            </div>
          </div>
        </>
      ) : null}

      {deleteAsk ? (
        <div className="modal-backdrop" onClick={() => setDeleteAsk(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 480 }}>
            <div className="row between">
              <h3>Excluir minha conta</h3>
              <button className="btn btn-ghost btn-sm" onClick={() => setDeleteAsk(false)} aria-label="Fechar"><Icon name="x" size={16} /></button>
            </div>
            <div className="stack" style={{ marginTop: 10 }}>
              <div className="alert danger small">
                <div>
                  <div className="alert-title">Esta ação é permanente</div>
                  Todos os seus projetos, vídeos gerados, uploads, personagens, créditos e assinaturas serão excluídos. Não é possível recuperar depois.
                </div>
              </div>
              <div className="field">
                <label htmlFor="del-confirm">Digite <strong>EXCLUIR</strong> para confirmar</label>
                <input id="del-confirm" className="input" value={deleteConfirmText} onChange={(e) => setDeleteConfirmText(e.target.value)} placeholder="EXCLUIR" />
              </div>
              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button className="btn" onClick={() => setDeleteAsk(false)}>Cancelar</button>
                <button className="btn btn-danger" disabled={deleteBusy || deleteConfirmText.trim().toUpperCase() !== 'EXCLUIR'} onClick={deleteAccount}>
                  {deleteBusy ? <Spinner /> : null} Excluir minha conta
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

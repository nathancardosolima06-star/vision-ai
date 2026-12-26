import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { api, ApiError } from '../lib/api';
import { useToast } from '../components/Toast';
import { Icon } from '../components/Icon';
import { ConfirmModal, Empty, ErrorBox, Modal, Spinner, StatusBadge, errorMessage } from '../components/ui';
import { downloadWithAuth, formatDate, formatDateTime, formatDuration, modeLabel, statusLabel } from '../lib/format';

type Project = {
  id: string; title: string; description?: string | null; kind?: string; folder?: string | null;
  styleId?: string | null; modelId?: string | null; status?: string; isDemo?: boolean;
  coverUrl?: string | null; createdAt: string; updatedAt?: string;
};

type Generation = any;

const PAGE_SIZE = 24;

export default function Projects() {
  const toast = useToast();
  const [search, setSearch] = useSearchParams();
  const highlight = search.get('highlight') || '';

  const [projects, setProjects] = useState<Project[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [folders, setFolders] = useState<string[]>([]);
  const [styles, setStyles] = useState<any[]>([]);
  const [models, setModels] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [filters, setFilters] = useState({
    styleId: '', modelId: '', status: '', folder: '', from: '', to: '',
  });

  const [renaming, setRenaming] = useState<Project | null>(null);
  const [renameTitle, setRenameTitle] = useState('');
  const [renameFolder, setRenameFolder] = useState('');
  const [deleting, setDeleting] = useState<Project | null>(null);
  const [busy, setBusy] = useState(false);

  const [open, setOpen] = useState<Project | null>(null);
  const [openData, setOpenData] = useState<{ data: any; generations: Generation[] } | null>(null);
  const [openLoading, setOpenLoading] = useState(false);
  const [openError, setOpenError] = useState('');

  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newFolder, setNewFolder] = useState('');

  // Estilos e modelos apenas para os filtros.
  useEffect(() => {
    (async () => {
      const [s, m] = await Promise.all([
        api<{ styles: any[] }>('/styles').catch(() => ({ styles: [] })),
        api<{ models: any[] }>('/models').catch(() => ({ models: [] })),
      ]);
      setStyles(s.styles || []);
      setModels(m.models || []);
    })();
  }, []);

  const query = useMemo(() => {
    const q = new URLSearchParams();
    q.set('page', String(page));
    q.set('limit', String(PAGE_SIZE));
    if (filters.styleId) q.set('styleId', filters.styleId);
    if (filters.modelId) q.set('modelId', filters.modelId);
    if (filters.status) q.set('status', filters.status);
    if (filters.folder) q.set('folder', filters.folder);
    if (filters.from) q.set('from', filters.from);
    if (filters.to) q.set('to', filters.to);
    return q.toString();
  }, [page, filters]);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const out = await api<{ projects: Project[]; total: number; folders: string[] }>(`/projects?${query}`);
      setProjects(out.projects || []);
      setTotal(out.total || 0);
      setFolders(out.folders || []);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [query]);

  useEffect(() => { load(); }, [load]);

  // Abre automaticamente o projeto destacado (vindo do estúdio de criação).
  useEffect(() => {
    if (!highlight || !projects.length) return;
    const p = projects.find((x) => x.id === highlight);
    if (p) openProject(p);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlight, projects.length]);

  async function openProject(p: Project) {
    setOpen(p); setOpenData(null); setOpenError(''); setOpenLoading(true);
    try {
      const out = await api<{ project: Project; data: any; generations: Generation[] }>(`/projects/${p.id}`);
      setOpenData({ data: out.data || {}, generations: out.generations || [] });
    } catch (err) {
      setOpenError(errorMessage(err));
    } finally {
      setOpenLoading(false);
    }
  }

  async function createProject() {
    const title = newTitle.trim();
    if (!title) { toast.error('Informe um nome para o projeto.'); return; }
    setBusy(true);
    try {
      await api('/projects', { method: 'POST', body: { title, folder: newFolder.trim() || undefined } });
      toast.ok('Projeto criado.');
      setCreating(false); setNewTitle(''); setNewFolder('');
      await load();
    } catch (err) { toast.error(errorMessage(err)); } finally { setBusy(false); }
  }

  async function saveRename() {
    if (!renaming) return;
    if (!renameTitle.trim()) { toast.error('O nome do projeto não pode ficar vazio.'); return; }
    setBusy(true);
    try {
      await api(`/projects/${renaming.id}`, { method: 'PATCH', body: { title: renameTitle.trim(), folder: renameFolder.trim() || null } });
      toast.ok('Projeto atualizado.');
      setRenaming(null);
      await load();
    } catch (err) { toast.error(errorMessage(err)); } finally { setBusy(false); }
  }

  async function duplicateProject(p: Project) {
    try {
      await api(`/projects/${p.id}/duplicate`, { method: 'POST' });
      toast.ok('Projeto duplicado.');
      await load();
    } catch (err) { toast.error(errorMessage(err)); }
  }

  async function confirmDelete() {
    if (!deleting) return;
    setBusy(true);
    try {
      await api(`/projects/${deleting.id}`, { method: 'DELETE' });
      toast.ok('Projeto excluído. Os vídeos continuam disponíveis em Meus projetos e na biblioteca.');
      setDeleting(null);
      if (open?.id === deleting.id) { setOpen(null); setOpenData(null); }
      await load();
    } catch (err) { toast.error(errorMessage(err)); } finally { setBusy(false); }
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const activeFilterCount = Object.values(filters).filter(Boolean).length;

  function clearFilters() {
    setFilters({ styleId: '', modelId: '', status: '', folder: '', from: '', to: '' });
    setPage(1);
  }

  return (
    <div className="stack">
      <div className="section-head">
        <div>
          <h2>Meus projetos</h2>
          <p className="muted small">Sua galeria pessoal: reproduza, renomeie, organize em pastas, baixe e reutilize configurações. {total} projeto{total === 1 ? '' : 's'}.</p>
        </div>
        <div className="row">
          <button className="btn btn-primary" onClick={() => setCreating(true)}><Icon name="plus" size={16} /> Novo projeto</button>
        </div>
      </div>

      <div className="card">
        <div className="card-title"><Icon name="filter" size={16} style={{ color: '#b29bff' }} /> Filtros {activeFilterCount ? <span className="badge purple">{activeFilterCount} ativo{activeFilterCount === 1 ? '' : 's'}</span> : null}</div>
        <div className="grid grid-3">
          <div className="field">
            <label htmlFor="f-style">Estilo</label>
            <select id="f-style" className="select" value={filters.styleId} onChange={(e) => { setFilters({ ...filters, styleId: e.target.value }); setPage(1); }}>
              <option value="">Todos os estilos</option>
              {styles.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="f-model">Modelo</label>
            <select id="f-model" className="select" value={filters.modelId} onChange={(e) => { setFilters({ ...filters, modelId: e.target.value }); setPage(1); }}>
              <option value="">Todos os modelos</option>
              {models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="f-status">Status</label>
            <select id="f-status" className="select" value={filters.status} onChange={(e) => { setFilters({ ...filters, status: e.target.value }); setPage(1); }}>
              <option value="">Todos os status</option>
              {['draft', 'queued', 'processing', 'completed', 'failed', 'canceled'].map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="f-folder">Pasta</label>
            <select id="f-folder" className="select" value={filters.folder} onChange={(e) => { setFilters({ ...filters, folder: e.target.value }); setPage(1); }}>
              <option value="">Todas as pastas</option>
              {folders.map((f) => <option key={f} value={f}>{f}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="f-from">Criado a partir de</label>
            <input id="f-from" type="date" className="input" value={filters.from} onChange={(e) => { setFilters({ ...filters, from: e.target.value }); setPage(1); }} />
          </div>
          <div className="field">
            <label htmlFor="f-to">Criado até</label>
            <input id="f-to" type="date" className="input" value={filters.to} onChange={(e) => { setFilters({ ...filters, to: e.target.value }); setPage(1); }} />
          </div>
        </div>
        {activeFilterCount ? <button className="btn btn-ghost btn-sm" onClick={clearFilters}>Limpar filtros</button> : null}
      </div>

      {error ? <ErrorBox message={error} onRetry={load} /> : null}

      {loading ? (
        <div className="project-grid">
          {[1, 2, 3, 4, 5, 6].map((i) => <div key={i} className="card skeleton" style={{ height: 250 }} />)}
        </div>
      ) : projects.length === 0 ? (
        <Empty
          icon="folder"
          title={activeFilterCount ? 'Nenhum projeto com esses filtros' : 'Você ainda não tem projetos'}
          action={
            activeFilterCount
              ? <button className="btn" onClick={clearFilters}>Limpar filtros</button>
              : <Link to="/texto-para-video" className="btn btn-primary"><Icon name="sparkles" size={16} /> Criar meu primeiro vídeo</Link>
          }
        >
          {activeFilterCount
            ? 'Ajuste os filtros acima para encontrar seus projetos.'
            : 'Cada vídeo gerado abre automaticamente um projeto com miniatura, estilo, modelo, status, duração e resolução. Você pode baixar, editar, duplicar configurações e organizar em pastas.'}
        </Empty>
      ) : (
        <div className="project-grid">
          {projects.map((p) => {
            const art = p.styleId ? `/api/styles/${encodeURIComponent(p.styleId)}/art.svg` : null;
            return (
              <div key={p.id} className="card project-card">
                <div className="thumb-wrap" onClick={() => openProject(p)} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') openProject(p); }}>
                  <img
                    src={p.coverUrl || art || '/api/styles/ultra-realista/art.svg'}
                    alt={p.title}
                    loading="lazy"
                    onError={(e) => { const img = e.currentTarget as HTMLImageElement; if (art && img.src !== location.origin + art) img.src = art; }}
                  />
                  <div className="thumb-overlay">
                    <span className="badge purple">{p.isDemo ? 'Demonstração' : statusLabel(p.status)}</span>
                    {p.folder ? <span className="badge blue">{p.folder}</span> : null}
                    <span className="thumb-play"><Icon name="play" size={22} /></span>
                  </div>
                </div>
                <div className="card-body">
                  <div className="row between">
                    <strong style={{ fontSize: 15, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.title}</strong>
                  </div>
                  <div className="tiny muted">{formatDate(p.createdAt)} · {modeLabel(p.kind || 'text_to_video')}</div>
                  <div className="row" style={{ gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
                    <button className="btn btn-sm btn-primary" onClick={() => openProject(p)}><Icon name="play" size={13} /> Abrir</button>
                    <button className="btn btn-sm" onClick={() => { setRenaming(p); setRenameTitle(p.title); setRenameFolder(p.folder || ''); }}><Icon name="edit" size={13} /> Renomear</button>
                    <button className="btn btn-sm" title="Duplicar configurações do projeto" onClick={() => duplicateProject(p)}><Icon name="copy" size={13} /></button>
                    <button className="btn btn-sm btn-danger" title="Excluir projeto" onClick={() => setDeleting(p)}><Icon name="trash" size={13} /></button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {totalPages > 1 ? (
        <div className="row between">
          <span className="small muted">Página {page} de {totalPages}</span>
          <div className="row">
            <button className="btn btn-sm" disabled={page <= 1} onClick={() => setPage((n) => Math.max(1, n - 1))}>Anterior</button>
            <button className="btn btn-sm" disabled={page >= totalPages} onClick={() => setPage((n) => Math.min(totalPages, n + 1))}>Próxima</button>
          </div>
        </div>
      ) : null}

      {/* Modal: abrir projeto */}
      {open ? (
        <Modal title={open.title} onClose={() => { setOpen(null); setOpenData(null); }}>
          <div className="stack">
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              {open.styleId ? <span className="badge purple">{styles.find((s) => s.id === open.styleId)?.name || open.styleId}</span> : null}
              {open.modelId ? <span className="badge blue">{models.find((m) => m.id === open.modelId)?.name || open.modelId}</span> : null}
              <span className="badge">{statusLabel(open.status)}</span>
              {open.folder ? <span className="badge">{open.folder}</span> : null}
              <span className="tiny muted">Criado em {formatDateTime(open.createdAt)}</span>
            </div>
            {open.description ? <p className="small muted">{open.description}</p> : null}

            <div className="row">
              <button className="btn btn-sm" onClick={() => { setRenaming(open); setRenameTitle(open.title); setRenameFolder(open.folder || ''); }}><Icon name="edit" size={14} /> Renomear</button>
              <button className="btn btn-sm" onClick={() => duplicateProject(open)}><Icon name="copy" size={14} /> Duplicar configurações</button>
              <button className="btn btn-sm btn-danger" onClick={() => setDeleting(open)}><Icon name="trash" size={14} /> Excluir</button>
              {openData?.data?.config ? (
                <Link className="btn btn-sm btn-primary" to={`/${openData.data.config.mode === 'image_to_video' ? 'imagem-para-video' : openData.data.config.mode === 'video_to_video' ? 'video-para-video' : 'texto-para-video'}${open.styleId ? `?style=${encodeURIComponent(open.styleId)}` : ''}`}>
                  <Icon name="sparkles" size={14} /> Reutilizar configuração
                </Link>
              ) : null}
            </div>

            {openLoading ? <Spinner label="Carregando vídeos do projeto..." /> : null}
            {openError ? <ErrorBox message={openError} onRetry={() => openProject(open)} /> : null}

            {openData && openData.generations.length === 0 ? (
              <div className="alert info small">Este projeto ainda não tem vídeos gerados. Abra o estúdio com a configuração acima para gerar.</div>
            ) : null}

            {openData?.generations.map((g) => (
              <div key={g.id} className="card flat">
                <div className="row between">
                  <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                    <StatusBadge status={g.status} />
                    <strong className="small">{g.modelName || g.modelId || 'Modelo'}</strong>
                    <span className="tiny muted">{formatDuration(g.durationSec)} · {g.resolution} · {g.aspectRatio || '—'}</span>
                  </div>
                  <span className="tiny muted">{formatDateTime(g.createdAt)}</span>
                </div>
                {g.prompt ? <p className="small" style={{ marginTop: 6 }}>{g.prompt}</p> : null}
                {g.resultUrl ? (
                  <video src={g.resultUrl} controls playsInline style={{ width: '100%', borderRadius: 12, marginTop: 8, background: '#000', maxHeight: 420 }} />
                ) : g.thumbnailUrl ? (
                  <img src={g.thumbnailUrl} alt="Miniatura" style={{ width: '100%', borderRadius: 12, marginTop: 8, maxHeight: 220, objectFit: 'cover' }} />
                ) : null}
                {g.status === 'failed' ? <div className="alert danger small" style={{ marginTop: 8 }}>{g.errorMessage || 'A geração falhou.'}</div> : null}
                {g.status === 'completed' && g.resultUrl ? (
                  <div className="row" style={{ marginTop: 8 }}>
                    <button className="btn btn-sm btn-primary" onClick={() => downloadWithAuth(g.resultUrl, `${(open.title || 'visionai').replace(/[^\w\-]+/g, '_')}.mp4`)}>
                      <Icon name="download" size={14} /> Baixar resultado
                    </button>
                    <Link className="btn btn-sm" to={`/editor?generation=${encodeURIComponent(g.id)}`}><Icon name="scissors" size={14} /> Editar no editor</Link>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        </Modal>
      ) : null}

      {/* Modal: novo projeto */}
      {creating ? (
        <Modal title="Novo projeto" onClose={() => setCreating(false)}>
          <div className="stack">
            <div className="field">
              <label htmlFor="np-title">Nome do projeto</label>
              <input id="np-title" className="input" maxLength={120} value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="Ex.: Campanha de lançamento" />
            </div>
            <div className="field">
              <label htmlFor="np-folder">Pasta (opcional)</label>
              <input id="np-folder" className="input" list="np-folders" maxLength={60} value={newFolder} onChange={(e) => setNewFolder(e.target.value)} placeholder="Ex.: Clientes" />
              <datalist id="np-folders">{folders.map((f) => <option key={f} value={f} />)}</datalist>
            </div>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => setCreating(false)}>Cancelar</button>
              <button className="btn btn-primary" disabled={busy || !newTitle.trim()} onClick={createProject}>{busy ? <Spinner /> : null} Criar projeto</button>
            </div>
          </div>
        </Modal>
      ) : null}

      {/* Modal: renomear */}
      {renaming ? (
        <Modal title="Renomear projeto" onClose={() => setRenaming(null)}>
          <div className="stack">
            <div className="field">
              <label htmlFor="rn-title">Nome do projeto</label>
              <input id="rn-title" className="input" maxLength={120} value={renameTitle} onChange={(e) => setRenameTitle(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="rn-folder">Pasta</label>
              <input id="rn-folder" className="input" list="rn-folders" maxLength={60} value={renameFolder} onChange={(e) => setRenameFolder(e.target.value)} placeholder="Sem pasta" />
              <datalist id="rn-folders">{folders.map((f) => <option key={f} value={f} />)}</datalist>
            </div>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => setRenaming(null)}>Cancelar</button>
              <button className="btn btn-primary" disabled={busy} onClick={saveRename}>{busy ? <Spinner /> : null} Salvar</button>
            </div>
          </div>
        </Modal>
      ) : null}

      {deleting ? (
        <ConfirmModal
          title="Excluir projeto"
          message={`Excluir "${deleting.title}"? Os vídeos gerados continuam salvos na sua conta, mas deixam de ficar vinculados a este projeto. Esta ação não pode ser desfeita.`}
          confirmLabel="Excluir projeto"
          danger
          busy={busy}
          onCancel={() => setDeleting(null)}
          onConfirm={confirmDelete}
        />
      ) : null}
    </div>
  );
}

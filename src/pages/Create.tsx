import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { api, ApiError, uploadWithProgress } from '../lib/api';
import { useAuth } from '../state/AuthContext';
import { useToast } from '../components/Toast';
import { Icon } from '../components/Icon';
import { ErrorBox, InfoRow, Spinner, StatusBadge, errorMessage } from '../components/ui';
import { formatDuration, modeLabel } from '../lib/format';

export type Mode = 'text_to_video' | 'image_to_video' | 'video_to_video';

const MODE_META: Record<Mode, { title: string; subtitle: string; promptLabel: string; promptPlaceholder: string; needsUpload: 'image' | 'video' | null }> = {
  text_to_video: {
    title: 'Texto para vídeo',
    subtitle: 'Descreva detalhadamente a cena. O prompt e o estilo escolhidos são enviados ao modelo de vídeo real.',
    promptLabel: 'Descrição da cena',
    promptPlaceholder: 'Ex.: Um carro esportivo atravessando uma cidade futurista durante a noite, com iluminação cinematográfica, reflexos nas ruas molhadas e câmera acompanhando o veículo.',
    needsUpload: null,
  },
  image_to_video: {
    title: 'Imagem para vídeo',
    subtitle: 'Envie uma imagem (PNG, JPG, JPEG ou WEBP) e descreva o movimento desejado. A imagem é enviada como referência real ao modelo.',
    promptLabel: 'Movimento desejado',
    promptPlaceholder: 'Ex.: Faça o personagem virar lentamente a cabeça, olhar para a câmera e começar a caminhar.',
    needsUpload: 'image',
  },
  video_to_video: {
    title: 'Vídeo para vídeo',
    subtitle: 'Envie um vídeo como referência ou material de edição e descreva as modificações desejadas.',
    promptLabel: 'Modificações desejadas',
    promptPlaceholder: 'Ex.: Transforme a cena em animação 3D estilizada, mantendo a composição e o movimento da câmera.',
    needsUpload: 'video',
  },
};

const RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'];

export default function Create({ mode: forcedMode }: { mode?: Mode }) {
  const params = useParams();
  const mode: Mode = forcedMode || (params.mode as Mode) || 'text_to_video';
  const meta = MODE_META[mode] || MODE_META.text_to_video;
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const toast = useToast();
  const { user, wallet, config, refreshWallet } = useAuth();

  const [models, setModels] = useState<any[]>([]);
  const [styles, setStyles] = useState<any[]>([]);
  const [catalog, setCatalog] = useState<any>({});
  const [characters, setCharacters] = useState<any[]>([]);
  const [folders, setFolders] = useState<string[]>([]);
  const [loadingCatalog, setLoadingCatalog] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [form, setForm] = useState({
    prompt: search.get('prompt') || '',
    negativePrompt: '',
    styleId: search.get('style') || '',
    modelId: '',
    resolution: '',
    durationSec: 0,
    aspectRatio: '16:9',
    cameraMovement: '',
    cameraAngle: '',
    lighting: '',
    speed: '',
    quality: '',
    title: '',
    folder: '',
    characterIds: [] as string[],
  });
  const [assets, setAssets] = useState<any[]>([]);
  const [uploading, setUploading] = useState<{ name: string; pct: number } | null>(null);
  const [drag, setDrag] = useState(false);

  const [quote, setQuote] = useState<any | null>(null);
  const [quoteError, setQuoteError] = useState('');
  const [quoting, setQuoting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [current, setCurrent] = useState<any | null>(null);
  const [jobInfo, setJobInfo] = useState<any | null>(null);
  const requestId = useRef<string>('');
  const pollTimer = useRef<number | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);

  const limits = user?.limits;
  const modelAvailable = models.some((m) => m.available && m.modalities.includes(mode));

  // Carrega catálogo, modelos, estilos, personagens e pastas.
  const loadAll = useCallback(async () => {
    setLoadingCatalog(true); setLoadError('');
    try {
      const [m, s, c, ch, f] = await Promise.all([
        api<{ models: any[] }>('/models'),
        api<{ styles: any[] }>('/styles'),
        api('/catalog'),
        api<{ characters: any[] }>('/characters').catch(() => ({ characters: [] })),
        api<{ folders: string[] }>('/folders').catch(() => ({ folders: [] })),
      ]);
      const list = m.models || [];
      setModels(list);
      setStyles(s.styles || []);
      setCatalog(c || {});
      setCharacters(ch.characters || []);
      setFolders(f.folders || []);

      setForm((prev) => {
        if (prev.modelId) return prev;
        const usable = list.filter((x) => x.available && x.modalities.includes(mode));
        const preferred = usable[0] || list.find((x) => x.modalities.includes(mode)) || list[0];
        if (!preferred) return prev;
        const maxRes = user?.limits?.maxResolution || '720p';
        const allowedRes = (preferred.resolutions || []).filter((r: string) => (catalog?.resolutionOrder || []).indexOf(r) <= (catalog?.resolutionOrder || []).indexOf(maxRes));
        const res = allowedRes.includes(maxRes) ? maxRes : allowedRes[allowedRes.length - 1] || preferred.resolutions?.[0] || '720p';
        const maxDur = Math.min(Number(preferred.maxDurationSec) || 5, Number(user?.limits?.maxDurationSec) || 5);
        const durations: number[] = preferred.durations || [];
        const dur = durations.filter((d) => d <= maxDur).pop() || durations[0] || maxDur;
        return { ...prev, modelId: preferred.id, resolution: res, durationSec: dur };
      });
    } catch (err) {
      setLoadError(errorMessage(err));
    } finally {
      setLoadingCatalog(false);
    }
  }, [mode, user?.limits?.maxResolution, user?.limits?.maxDurationSec]);

  useEffect(() => { loadAll(); }, [loadAll]);

  const selectedModel = useMemo(() => models.find((m) => m.id === form.modelId) || null, [models, form.modelId]);
  const selectedStyle = useMemo(() => styles.find((s) => s.id === form.styleId) || null, [styles, form.styleId]);

  // Ajusta resolução/duração quando o modelo ou o plano mudam.
  useEffect(() => {
    if (!selectedModel) return;
    const order = (catalog?.resolutions || ['480p', '720p', '1080p', '2K', '4K']);
    const maxRes = limits?.maxResolution || '720p';
    const modelRes: string[] = selectedModel.resolutions || [];
    const allowedRes = modelRes.filter((r) => order.indexOf(r) <= order.indexOf(maxRes));
    const nextRes = allowedRes.includes(form.resolution) ? form.resolution : (allowedRes[allowedRes.length - 1] || modelRes[0] || '720p');
    const maxDur = Math.min(Number(selectedModel.maxDurationSec) || 5, Number(limits?.maxDurationSec) || 5);
    const durations: number[] = (selectedModel.durations || []).filter((d: number) => d <= maxDur);
    const nextDur = form.durationSec && durations.includes(form.durationSec) ? form.durationSec : (durations[durations.length - 1] || durations[0] || Math.min(5, maxDur));
    if (nextRes !== form.resolution || nextDur !== form.durationSec) {
      setForm((p) => ({ ...p, resolution: nextRes, durationSec: nextDur }));
    }
  }, [selectedModel, limits?.maxResolution, limits?.maxDurationSec, catalog, form.resolution, form.durationSec]);

  // Câmera / iluminação / velocidade / qualidade disponíveis no catálogo do servidor.
  const movementOptions: any[] = catalog?.cameraMovements || [];
  const angleOptions: any[] = catalog?.cameraAngles || [];
  const lightingOptions: any[] = catalog?.lighting || [];
  const speedOptions: any[] = catalog?.speeds || [];
  const qualityOptions: any[] = catalog?.qualities || [];
  const aspectOptions: string[] = catalog?.aspectRatios || RATIOS;

  const payload = useMemo(() => ({
    mode,
    modelId: form.modelId,
    prompt: form.prompt.trim(),
    negativePrompt: form.negativePrompt.trim() || undefined,
    styleId: form.styleId || undefined,
    resolution: form.resolution,
    durationSec: Number(form.durationSec) || undefined,
    aspectRatio: form.aspectRatio,
    cameraMovement: form.cameraMovement || undefined,
    cameraAngle: form.cameraAngle || undefined,
    lighting: form.lighting || undefined,
    speed: form.speed || undefined,
    quality: form.quality || undefined,
    characterIds: form.characterIds,
    assetIds: assets.map((a) => a.id),
    title: form.title.trim() || undefined,
    folder: form.folder || undefined,
  }), [form, assets, mode]);

  // Cotação real do servidor (custo, limites, disponibilidade) com debounce.
  useEffect(() => {
    if (!form.modelId || !form.prompt.trim()) { setQuote(null); setQuoteError(''); return; }
    setQuoting(true);
    const t = window.setTimeout(async () => {
      try {
        const q = await api('/generations/quote', { method: 'POST', body: payload });
        setQuote(q); setQuoteError('');
      } catch (err) {
        setQuote(null);
        setQuoteError(err instanceof ApiError ? err.message : errorMessage(err));
      } finally {
        setQuoting(false);
      }
    }, 420);
    return () => { window.clearTimeout(t); setQuoting(false); };
  }, [payload, form.modelId, form.prompt]);

  // Upload com validação de tipo/tamanho no cliente (o servidor valida novamente).
  async function handleFiles(files: FileList | File[] | null) {
    if (!files) return;
    const arr = Array.from(files);
    if (!arr.length) return;
    const wantVideo = meta.needsUpload === 'video';
    const allowed = wantVideo ? ['mp4', 'webm', 'mov'] : ['png', 'jpg', 'jpeg', 'webp'];
    for (const file of arr) {
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      if (!allowed.includes(ext)) {
        toast.error(`Formato não permitido para este modo: "${file.name}". Aceitos: ${allowed.join(', ')}.`);
        continue;
      }
      setUploading({ name: file.name, pct: 0 });
      try {
        const out = await uploadWithProgress(file, (pct) => setUploading({ name: file.name, pct }));
        setAssets((prev) => [...prev, out.asset]);
        toast.ok(`Arquivo enviado: ${file.name}`);
      } catch (err) {
        toast.error(`${file.name}: ${errorMessage(err)}`);
      } finally {
        setUploading(null);
      }
    }
    if (fileInput.current) fileInput.current.value = '';
  }

  function removeAsset(id: string) {
    // Remove localmente (o arquivo permanece disponível em Meus uploads para reutilização).
    setAssets((prev) => prev.filter((a) => a.id !== id));
  }

  // Envio da geração.
  async function generate() {
    setError('');
    if (!form.prompt.trim()) { setError('Descreva o vídeo que você deseja criar.'); return; }
    if (!form.modelId) { setError('Selecione um modelo de IA.'); return; }
    if (quote && quote.ok === false && quote.reason) { setError(quote.reason); return; }
    if (meta.needsUpload === 'image' && !form.assetIds.length && assets.length === 0 && mode === 'image_to_video' && !assets.length) {
      // A orientação abaixo depende do modelo suportar imagem de referência; o servidor valida e devolve mensagem clara.
    }
    if (mode === 'video_to_video' || mode === 'image_to_video') {
      if (!assets.length) { setError(`Envie ${mode === 'video_to_video' ? 'um vídeo' : 'ao menos uma imagem'} de referência para este modo.`); return; }
    }
    setSubmitting(true);
    if (!requestId.current) requestId.current = `req_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    try {
      const out = await api('/generations', { method: 'POST', body: { ...payload, requestId: requestId.current } });
      setCurrent(out.generation);
      setJobInfo(out.job || null);
      requestId.current = '';
      toast.ok('Tarefa criada. Acompanhe o status real do provedor ao lado.');
      await refreshWallet();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  // Acompanhamento por polling do status real (sem inventar progresso).
  const poll = useCallback(async (id: string) => {
    try {
      const out = await api<{ generation: any; job: any }>(`/generations/${id}`);
      setCurrent(out.generation);
      setJobInfo(out.job || null);
      const st = out.generation?.status;
      if (st === 'completed' || st === 'failed' || st === 'canceled') {
        refreshWallet();
        if (st === 'completed') toast.ok('Vídeo gerado com sucesso.');
        if (st === 'failed') toast.error(out.generation?.errorMessage || 'A geração falhou. Créditos estornados quando aplicável.');
      }
      return st;
    } catch { return undefined; }
  }, [refreshWallet, toast]);

  useEffect(() => {
    if (!current?.id) return;
    const st = current.status;
    if (st === 'completed' || st === 'failed' || st === 'canceled') return;
    pollTimer.current = window.setInterval(() => { poll(current.id); }, 3000);
    return () => { if (pollTimer.current) window.clearInterval(pollTimer.current); };
  }, [current?.id, current?.status, poll]);

  const [busyCancel, setBusyCancel] = useState(false);
  async function cancel() {
    if (!current?.id) return;
    setBusyCancel(true);
    try {
      const out = await api<any>(`/generations/${current.id}/cancel`, { method: 'POST' });
      setCurrent(out.generation);
      await refreshWallet();
      toast.ok('Geração cancelada.');
    } catch (err) { toast.error(errorMessage(err)); } finally { setBusyCancel(false); }
  }

  function toggleCharacter(id: string) {
    setForm((p) => ({
      ...p,
      characterIds: p.characterIds.includes(id) ? p.characterIds.filter((x) => x !== id) : [...p.characterIds, id],
    }));
  }

  const maxRes = limits?.maxResolution || '720p';
  const resOrder: string[] = catalog?.resolutions || ['480p', '720p', '1080p', '2K', '4K'];
  const modelRes: string[] = selectedModel?.resolutions || resOrder;
  const shownRes = modelRes.filter((r) => resOrder.indexOf(r) <= resOrder.indexOf(maxRes));
  const maxDur = Math.min(Number(selectedModel?.maxDurationSec) || 5, Number(limits?.maxDurationSec) || 5);
  const shownDurs: number[] = (selectedModel?.durations || [5]).filter((d: number) => d <= maxDur);

  const genStatus = current?.status;
  const active = genStatus && !['completed', 'failed', 'canceled'].includes(genStatus);
  const processMs = jobInfo?.progress;

  return (
    <div className="stack">
      {config?.demoMode ? (
        <div className="alert warn">
          <Icon name="alert" size={18} style={{ color: 'var(--warn)', flex: 'none', marginTop: 1 }} />
          <div>
            <div className="alert-title">Modo demonstração — nenhum provedor de vídeo conectado</div>
            <div>
              Você pode configurar todas as opções e ver o custo em créditos, mas a geração real só acontece com um provedor conectado
              {config?.generation?.providers?.length ? ` (${config.generation.providers.map((p: any) => `${p.name}: ${(p.requiredEnv || []).join(' ou ')}`).join(' · ')})` : ' (OPENAI_API_KEY ou FAL_KEY)'}.
              Nenhum crédito é descontado enquanto a geração real não estiver disponível.
            </div>
          </div>
        </div>
      ) : null}

      {loadError ? <ErrorBox message={loadError} onRetry={loadAll} /> : null}

      <div className="studio-grid">
        {/* Coluna esquerda: entradas e parâmetros */}
        <div className="stack">
          <div className="card">
            <div className="row between" style={{ marginBottom: 6 }}>
              <div>
                <h2 style={{ fontSize: 21 }}>{meta.title}</h2>
                <p className="muted small" style={{ maxWidth: 620 }}>{meta.subtitle}</p>
              </div>
              <span className="badge purple">Plano {user?.planName}{user?.isSpecial ? ' · especial' : ''}</span>
            </div>

            {mode !== 'text_to_video' ? (
              <div className="col" style={{ marginTop: 16 }}>
                <span className="field-label">
                  {meta.needsUpload === 'video' ? 'Vídeo de referência' : 'Imagens de referência'}
                  <span className="tiny muted">
                    {meta.needsUpload === 'video'
                      ? `MP4, WEBM, MOV · até ${formatDuration(limits?.maxUploadDurationSec)} · máx. ${Math.round((config?.limits?.maxUploadBytes || 0) / 1073741824 * 10) / 10} GB`
                      : 'PNG, JPG, JPEG, WEBP · múltiplas imagens'}
                  </span>
                </span>
                <div
                  className={`upload-drop${drag ? ' drag' : ''}`}
                  onClick={() => fileInput.current?.click()}
                  onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
                  onDragLeave={() => setDrag(false)}
                  onDrop={(e) => { e.preventDefault(); setDrag(false); handleFiles(e.dataTransfer.files); }}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') fileInput.current?.click(); }}
                >
                  <input
                    ref={fileInput}
                    type="file"
                    hidden
                    accept={meta.needsUpload === 'video' ? 'video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov' : 'image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp'}
                    multiple={meta.needsUpload !== 'video'}
                    onChange={(e) => handleFiles(e.target.files)}
                  />
                  {uploading ? (
                    <div className="col" style={{ gap: 8 }}>
                      <span className="small">Enviando {uploading.name}... {uploading.pct}%</span>
                      <div className="progress-track"><div className="progress-fill" style={{ width: `${uploading.pct}%` }} /></div>
                    </div>
                  ) : (
                    <>
                      <Icon name="upload" size={22} style={{ color: '#b29bff' }} />
                      <div style={{ fontWeight: 600, marginTop: 6 }}>Arraste e solte ou clique para enviar</div>
                      <div className="tiny muted" style={{ marginTop: 4 }}>
                        {meta.needsUpload === 'video' ? 'Envie um vídeo para referência ou edição' : 'As imagens são enviadas como referência real ao modelo'}
                      </div>
                    </>
                  )}
                </div>
                {assets.length ? (
                  <div className="asset-thumbs">
                    {assets.map((a) => (
                      <div key={a.id} className="asset-thumb selected">
                        {a.mime?.startsWith('video') ? (
                          <video src={a.url} muted playsInline preload="metadata" />
                        ) : (
                          <img src={a.url} alt={a.originalName || 'Referência'} />
                        )}
                        <button className="rm" onClick={(e) => { e.stopPropagation(); removeAsset(a.id); }} aria-label="Remover arquivo"><Icon name="x" size={12} /></button>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          <div className="card col">
            <div className="field">
              <label htmlFor="prompt">{meta.promptLabel} <span className="tiny muted">{form.prompt.length}/4000</span></label>
              <textarea
                id="prompt"
                className="textarea"
                maxLength={4000}
                value={form.prompt}
                onChange={(e) => setForm({ ...form, prompt: e.target.value })}
                placeholder={meta.promptPlaceholder}
              />
            </div>
            <div className="field">
              <label htmlFor="negative">Prompt negativo (opcional) <span className="tiny muted">O que evitar na cena</span></label>
              <input id="negative" className="input" maxLength={800} value={form.negativePrompt} onChange={(e) => setForm({ ...form, negativePrompt: e.target.value })} placeholder="Ex.: texto, marca d'água, deformações, baixa qualidade" />
            </div>
            <div className="grid grid-2">
              <div className="field">
                <label htmlFor="title">Título do projeto (opcional)</label>
                <input id="title" className="input" maxLength={120} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Ex.: Cidade futurista à noite" />
              </div>
              <div className="field">
                <label htmlFor="folder">Pasta (opcional)</label>
                <input id="folder" className="input" list="folders-list" maxLength={60} value={form.folder} onChange={(e) => setForm({ ...form, folder: e.target.value })} placeholder="Ex.: Clientes" />
                <datalist id="folders-list">{folders.map((f) => <option key={f} value={f} />)}</datalist>
              </div>
            </div>
          </div>

          <div className="card col">
            <div className="card-title"><Icon name="palette" size={17} style={{ color: '#b29bff' }} /> Estilo visual</div>
            <p className="tiny muted" style={{ marginTop: -6 }}>O estilo selecionado é convertido em instruções reais enviadas ao modelo.</p>
            {styles.length === 0 ? <div className="muted small">Carregando estilos...</div> : (
              <div className="row" style={{ gap: 8, maxHeight: 196, overflowY: 'auto' }}>
                <button className={`chip${!form.styleId ? ' active' : ''}`} onClick={() => setForm({ ...form, styleId: '' })}>Automático</button>
                {styles.map((s) => (
                  <button
                    key={s.id}
                    className={`chip${form.styleId === s.id ? ' active' : ''}`}
                    onClick={() => setForm({ ...form, styleId: s.id })}
                    title={s.description || s.name}
                  >
                    {s.name}
                  </button>
                ))}
              </div>
            )}
            {selectedStyle ? (
              <div className="alert info" style={{ marginTop: 4 }}>
                <div>
                  <div className="alert-title">{selectedStyle.name} <span className="badge purple" style={{ marginLeft: 6 }}>{selectedStyle.category}</span></div>
                  <div className="small">{selectedStyle.description}</div>
                  {selectedStyle.promptHint ? <div className="tiny muted" style={{ marginTop: 4 }}>Prompt auxiliar: {selectedStyle.promptHint}</div> : null}
                </div>
              </div>
            ) : null}
            <Link to="/estilos" className="small" style={{ color: '#b8a4ff', fontWeight: 600 }}>Explorar biblioteca completa de estilos</Link>
          </div>

          <div className="card col">
            <div className="card-title"><Icon name="film" size={17} style={{ color: '#b29bff' }} /> Parâmetros técnicos e cinematográficos</div>
            {loadingCatalog ? <Spinner label="Carregando catálogo..." /> : (
              <div className="grid grid-2">
                <div className="field">
                  <label htmlFor="model">Modelo de IA</label>
                  <select id="model" className="select" value={form.modelId} onChange={(e) => setForm({ ...form, modelId: e.target.value })}>
                    {models.map((m) => (
                      <option key={m.id} value={m.id} disabled={!m.modalities.includes(mode)}>
                        {m.name} · {m.providerName} {m.available ? '' : '(indisponível)'} {m.modalities.includes(mode) ? '' : '— modo não suportado'}
                      </option>
                    ))}
                  </select>
                  {selectedModel ? (
                    <span className="tiny muted">
                      {selectedModel.available
                        ? `Provedor conectado · máx. ${formatDuration(selectedModel.maxDurationSec)} por geração`
                        : `Provedor não conectado: configure ${selectedModel.requiredEnv || 'as credenciais do provedor'} no servidor`}
                    </span>
                  ) : null}
                </div>
                <div className="field">
                  <label htmlFor="ratio">Proporção</label>
                  <select id="ratio" className="select" value={form.aspectRatio} onChange={(e) => setForm({ ...form, aspectRatio: e.target.value })}>
                    {aspectOptions.map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="res">Resolução <span className="tiny muted">Limite do seu plano: {maxRes}</span></label>
                  <select id="res" className="select" value={form.resolution} onChange={(e) => setForm({ ...form, resolution: e.target.value })}>
                    {shownRes.map((r) => <option key={r} value={r}>{r}</option>)}
                    {shownRes.length === 0 ? <option value={form.resolution}>{form.resolution}</option> : null}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="dur">Duração <span className="tiny muted">Limite do seu plano: {formatDuration(limits?.maxDurationSec)}</span></label>
                  <select id="dur" className="select" value={form.durationSec} onChange={(e) => setForm({ ...form, durationSec: Number(e.target.value) })}>
                    {shownDurs.map((d) => <option key={d} value={d}>{d} segundos</option>)}
                    {shownDurs.length === 0 ? <option value={form.durationSec}>{form.durationSec} segundos</option> : null}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="mov">Movimento de câmera</label>
                  <select id="mov" className="select" value={form.cameraMovement} onChange={(e) => setForm({ ...form, cameraMovement: e.target.value })}>
                    <option value="">Automático</option>
                    {movementOptions.map((o: any) => <option key={o.id} value={o.id}>{o.label}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="angle">Ângulo de câmera</label>
                  <select id="angle" className="select" value={form.cameraAngle} onChange={(e) => setForm({ ...form, cameraAngle: e.target.value })}>
                    <option value="">Automático</option>
                    {angleOptions.map((o: any) => <option key={o.id} value={o.id}>{o.label}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="light">Iluminação</label>
                  <select id="light" className="select" value={form.lighting} onChange={(e) => setForm({ ...form, lighting: e.target.value })}>
                    <option value="">Automático</option>
                    {lightingOptions.map((o: any) => <option key={o.id} value={o.id}>{o.label}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="speed">Velocidade</label>
                  <select id="speed" className="select" value={form.speed} onChange={(e) => setForm({ ...form, speed: e.target.value })}>
                    <option value="">Automático</option>
                    {speedOptions.map((o: any) => <option key={o.id} value={o.id}>{o.label}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="quality">Qualidade</label>
                  <select id="quality" className="select" value={form.quality} onChange={(e) => setForm({ ...form, quality: e.target.value })}>
                    <option value="">Automático</option>
                    {qualityOptions.map((o: any) => <option key={o.id} value={o.id}>{o.label}</option>)}
                  </select>
                </div>
              </div>
            )}
            <p className="tiny muted">
              Os controles cinematográficos e o estilo viram instruções reais no prompt enviado ao modelo. Quando o modelo não suporta
              algum parâmetro (como resolução nativa, proporção ou imagem de referência), o servidor informa a limitação em vez de simular.
            </p>
          </div>

          {characters.length ? (
            <div className="card col">
              <div className="card-title"><Icon name="users" size={17} style={{ color: '#b29bff' }} /> Personagens (consistência visual)</div>
              <p className="tiny muted" style={{ marginTop: -6 }}>Os personagens selecionados enviam referências e instruções de continuidade quando o modelo suporta.</p>
              <div className="row" style={{ gap: 10 }}>
                {characters.map((c) => {
                  const sel = form.characterIds.includes(c.id);
                  return (
                    <button key={c.id} className={`style-card${sel ? ' selected' : ''}`} style={{ width: 132, padding: 0 }} onClick={() => toggleCharacter(c.id)}>
                      {c.portraitUrl ? <img className="thumb" src={c.portraitUrl} alt={c.name} style={{ aspectRatio: '1 / 1' }} /> : <div className="thumb" style={{ aspectRatio: '1 / 1', display: 'grid', placeItems: 'center' }}><Icon name="user" /></div>}
                      <div className="meta" style={{ padding: '8px 10px' }}>
                        <div className="name tiny">{c.name}</div>
                        <div className="tiny muted">{sel ? 'Selecionado' : 'Selecionar'}</div>
                      </div>
                    </button>
                  );
                })}
              </div>
              <Link to="/personagens" className="small" style={{ color: '#b8a4ff', fontWeight: 600 }}>Gerenciar personagens</Link>
            </div>
          ) : (
            <div className="card flat row between">
              <div className="small muted">Quer manter o mesmo personagem entre cenas? Crie personagens reutilizáveis com imagens de referência e instruções de continuidade.</div>
              <Link to="/personagens" className="btn btn-sm">Criar personagem</Link>
            </div>
          )}
        </div>

        {/* Coluna direita: prévia, custo e acompanhamento */}
        <div className="stack preview-panel">
          <div className="card col">
            <div className="card-title"><Icon name="bolt" size={17} style={{ color: '#b29bff' }} /> Custo e disponibilidade</div>
            <div className="preview-frame" style={{ backgroundImage: current?.thumbnailUrl ? `url("${current.thumbnailUrl}")` : undefined }}>
              {current?.resultUrl ? (
                <video src={current.resultUrl} controls playsInline style={{ width: '100%', height: '100%' }} />
              ) : form.styleId && selectedStyle ? (
                <img src={`/api/styles/${encodeURIComponent(selectedStyle.id)}/art.svg`} alt={selectedStyle.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
              ) : (
                <div className="col" style={{ alignItems: 'center', gap: 6 }}>
                  <Icon name="video" size={30} style={{ opacity: 0.5 }} />
                  <span className="tiny">{meta.title}</span>
                </div>
              )}
            </div>

            {quoting ? <div className="small muted"><Spinner label="Calculando custo..." /></div> : null}
            {quoteError ? <div className="alert danger small">{quoteError}</div> : null}
            {quote && quote.ok !== false ? (
              <div className="col" style={{ gap: 8 }}>
                <InfoRow label="Custo desta geração">
                  <strong style={{ fontFamily: 'Sora', fontSize: 18 }}>{quote.cost} créditos</strong>
                </InfoRow>
                <InfoRow label="Duração / blocos">{quote.durationSec}s · {quote.blocks} × 5s · {quote.creditsPer5s} créditos por bloco</InfoRow>
                <InfoRow label="Modelo / provedor">{quote.modelName || selectedModel?.name} · {quote.providerName || selectedModel?.providerName}</InfoRow>
                {quote.unlimited || wallet?.unlimited ? (
                  <div className="alert ok small"><strong>Créditos ilimitados</strong> — conta administrativa especial: nenhum desconto será feito.</div>
                ) : (
                  <>
                    <InfoRow label="Saldo disponível">{quote.available} créditos (diários: {quote.daily} · mensais: {quote.monthly})</InfoRow>
                    <InfoRow label="Ordem de consumo">{quote.consumeDaily > 0 ? `${quote.consumeDaily} diários` : '0 diários'}{quote.consumeMonthly > 0 ? ` + ${quote.consumeMonthly} mensais` : ''}</InfoRow>
                    {!quote.sufficient ? (
                      <div className="alert danger small">
                        Saldo insuficiente: são necessários <strong>{quote.cost} créditos</strong> e você tem <strong>{quote.available}</strong> disponíveis. Faltam {Math.max(0, quote.cost - quote.available)} créditos.
                        {' '}<Link to="/planos" style={{ textDecoration: 'underline' }}>Ver planos</Link>
                      </div>
                    ) : null}
                  </>
                )}
                {quote.warnings?.length ? (
                  <div className="alert warn small"><div>{quote.warnings.map((w: string, i: number) => <div key={i}>• {w}</div>)}</div></div>
                ) : null}
              </div>
            ) : (!form.prompt.trim() ? <p className="small muted">Descreva a cena para ver o custo exato antes de gerar.</p> : null)}
            {quote && quote.ok === false ? <div className="alert warn small">{quote.reason}</div> : null}

            {!selectedModel?.available && selectedModel ? (
              <div className="alert warn small">
                <div>
                  <div className="alert-title">Modelo indisponível: provedor não conectado</div>
                  O provedor <strong>{selectedModel.providerName}</strong> ainda não está configurado no servidor. Variáveis necessárias: <strong>{selectedModel.requiredEnv || '—'}</strong>.
                  Você pode preparar todos os parâmetros; a geração será recusada sem descontar créditos até a conexão.
                </div>
              </div>
            ) : null}
            {!modelAvailable && !loadingCatalog ? (
              <div className="alert info small">Nenhum provedor de vídeo está conectado agora. A plataforma opera em modo demonstração para configuração e testes de fluxo, sem gerar vídeos fictícios.</div>
            ) : null}

            {error ? <div className="alert danger">{error}</div> : null}

            <button
              className="btn btn-primary btn-lg btn-block"
              onClick={generate}
              disabled={submitting || !form.prompt.trim() || !form.modelId || (quote && quote.ok !== false && quote.sufficient === false && !quote.unlimited) || !!(quote && quote.ok === false)}
            >
              {submitting ? <Spinner /> : <Icon name="sparkles" size={18} />}
              {wallet?.unlimited || quote?.unlimited ? 'Gerar vídeo' : quote?.cost ? `Gerar vídeo · ${quote.cost} créditos` : 'Gerar vídeo'}
            </button>
            <p className="tiny muted" style={{ textAlign: 'center' }}>
              Os créditos são reservados com segurança ao iniciar e estornados automaticamente se a plataforma ou o provedor impedir a geração.
            </p>
          </div>

          {current ? (
            <div className="card col">
              <div className="row between">
                <div className="card-title" style={{ marginBottom: 0 }}>Tarefa atual</div>
                <StatusBadge status={current.status} />
              </div>
              <div className="small muted">{current.title || form.title || 'Criação sem título'}</div>
              {active ? (
                <>
                  <div className="row between small">
                    <span className="muted">Status real informado pelo provedor</span>
                    <span>{current.status === 'waiting' || current.status === 'queued' ? 'Na fila' : current.status === 'submitting' ? 'Enviando...' : 'Processando...'}</span>
                  </div>
                  <div className="progress-track">
                    <div className="progress-fill" style={{ width: typeof processMs === 'number' ? `${Math.max(4, Math.min(100, processMs))}%` : '35%', opacity: typeof processMs === 'number' ? 1 : 0.7 }} />
                  </div>
                  <div className="tiny muted">
                    {typeof processMs === 'number' ? `Progresso informado pelo provedor: ${processMs}%` : 'O provedor ainda não informou porcentagem — não estimamos progresso.'}
                    {jobInfo?.attempts ? ` · tentativa ${jobInfo.attempts}` : ''}
                  </div>
                  <button className="btn btn-danger btn-sm" onClick={cancel} disabled={busyCancel}>{busyCancel ? <Spinner /> : null} Cancelar tarefa</button>
                </>
              ) : null}
              {current.status === 'failed' ? (
                <div className="alert danger small">
                  <div>
                    <div className="alert-title">Falha na geração</div>
                    {current.errorMessage || 'O provedor não concluiu a tarefa.'}
                    <div className="tiny muted" style={{ marginTop: 4 }}>Se houve cobrança, o estorno foi registrado automaticamente.</div>
                  </div>
                </div>
              ) : null}
              {current.status === 'canceled' ? <div className="alert warn small">Tarefa cancelada. Créditos reservados foram devolvidos.</div> : null}
              {current.status === 'completed' && current.resultUrl ? (
                <>
                  <div className="alert ok small">Vídeo concluído pelo provedor e salvo com segurança na sua conta.</div>
                  <div className="row">
                    <a className="btn btn-primary btn-sm grow" href={current.resultUrl} download onClick={(e) => { downloadWithAuth(current.resultUrl, `${(current.title || 'visionai').replace(/[^\w\-]+/g, '_')}.mp4`); e.preventDefault(); }}>
                      <Icon name="download" size={15} /> Baixar vídeo
                    </a>
                    <Link className="btn btn-sm grow" to={`/projetos?highlight=${encodeURIComponent(current.projectId || '')}`}>Abrir projeto</Link>
                  </div>
                  <button className="btn btn-sm" onClick={() => navigate(`/editor?generation=${encodeURIComponent(current.id)}`)}>
                    <Icon name="scissors" size={15} /> Editar no editor
                  </button>
                </>
              ) : null}
              <div className="tiny muted">Créditos registrados nesta tarefa: {current.creditsCharged ?? 0}{current.creditsRefunded ? ` (estornados: ${current.creditsRefunded})` : ''}</div>
            </div>
          ) : null}

          <div className="card flat small muted">
            <div className="card-title" style={{ fontSize: 14 }}>Como funciona</div>
            <div>1. O servidor valida plano, duração, resolução e conteúdo antes de qualquer cobrança.</div>
            <div>2. Os créditos são reservados (diários primeiro, depois mensais) e a tarefa entra na fila.</div>
            <div>3. O provedor real é consultado até concluir; a cobrança é confirmada só com o resultado.</div>
            <div>4. Em falha atribuível à plataforma ou ao provedor, os créditos são estornados automaticamente.</div>
          </div>
        </div>
      </div>
    </div>
  );
}

function downloadWithAuth(url: string, filename: string) {
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
}

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, uploadWithProgress } from '../lib/api';
import { useAuth } from '../state/AuthContext';
import { useToast } from '../components/Toast';
import { Icon } from '../components/Icon';
import { Empty, ErrorBox, InfoRow, Spinner, errorMessage } from '../components/ui';
import { downloadWithAuth, formatDuration, formatTime } from '../lib/format';

type Asset = { id: string; kind: string; mime: string; originalName?: string | null; url: string; durationSec?: number | null; sizeBytes?: number };
type Clip = { assetId: string; trimStart: number; trimEnd: number; label?: string; url?: string; durationSec?: number | null };
type TextItem = { text: string; start: number; end: number; position: 'top' | 'center' | 'bottom' };
type Caps = {
  ffmpeg: boolean; textOverlay: boolean; fontFile?: string | null; trim: boolean; concat: boolean;
  transitionFade: boolean; audioMix: boolean; exportMp4: boolean; message: string;
};

const RES_OPTIONS = ['720p', '1080p', '2k', '4k'] as const;

export default function Editor() {
  const { wallet } = useAuth();
  const toast = useToast();
  const [search] = useSearchParams();
  const fromGeneration = search.get('generation');

  const [caps, setCaps] = useState<Caps | null>(null);
  const [error, setError] = useState('');
  const [videos, setVideos] = useState<Asset[]>([]);
  const [audios, setAudios] = useState<Asset[]>([]);
  const [loading, setLoading] = useState(true);

  const [clips, setClips] = useState<Clip[]>([]);
  const [texts, setTexts] = useState<TextItem[]>([]);
  const [audio, setAudio] = useState<{ assetId: string; volume: number } | null>(null);
  const [transition, setTransition] = useState<'none' | 'fade'>('fade');
  const [transitionDuration, setTransitionDuration] = useState(0.6);
  const [resolution, setResolution] = useState<string>('720p');

  const [selectedIndex, setSelectedIndex] = useState<number>(-1);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadPct, setUploadPct] = useState(0);
  const [rendering, setRendering] = useState(false);
  const [renderOut, setRenderOut] = useState<any>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const videoInput = useRef<HTMLInputElement | null>(null);
  const audioInput = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const [cap, vids, auds] = await Promise.all([
        api<{ capabilities: Caps }>('/editor/capabilities'),
        api<{ assets: Asset[] }>('/uploads?kind=video'),
        api<{ assets: Asset[] }>('/uploads?kind=audio').catch(() => ({ assets: [] })),
      ]);
      setCaps(cap.capabilities);
      setVideos(vids.assets || []);
      setAudios(auds.assets || []);
      const maxRes = wallet?.planLimits?.maxResolution;
      if (maxRes && (RES_OPTIONS as readonly string[]).includes(maxRes)) setResolution(maxRes);
    } catch (err) { setError(errorMessage(err)); } finally { setLoading(false); }
  }, [wallet?.planLimits?.maxResolution]);
  useEffect(() => { load(); }, [load]);

  // Se veio de uma geração concluída, carrega o vídeo no primeiro clipe da linha do tempo.
  useEffect(() => {
    if (!fromGeneration || loading) return;
    (async () => {
      try {
        const out = await api<{ generation: any }>(`/generations/${fromGeneration}`);
        const g = out.generation;
        if (g?.resultAssetId) {
          setClips((prev) => (prev.some((c) => c.assetId === g.resultAssetId) ? prev
            : [...prev, { assetId: g.resultAssetId, trimStart: 0, trimEnd: Number(g.durationSec) || 5, label: g.title || 'Vídeo gerado', url: g.resultUrl, durationSec: g.durationSec }]));
          setSelectedIndex(0);
          toast.ok('Vídeo gerado adicionado à linha do tempo.');
        }
      } catch (err) { toast.error(errorMessage(err)); }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromGeneration, loading]);

  async function upload(kind: 'video' | 'audio', files: FileList | null) {
    if (!files || !files.length) return;
    setUploading(true); setUploadPct(0);
    try {
      for (const file of Array.from(files)) {
        const out = await uploadWithProgress(file, (pct) => setUploadPct(pct));
        const a = out.asset;
        if (a.kind !== kind) { toast.error(`${file.name}: tipo de arquivo inesperado.`); continue; }
        if (kind === 'video') {
          setVideos((prev) => [a, ...prev.filter((x) => x.id !== a.id)]);
          setClips((prev) => (prev.find((c) => c.assetId === a.id) ? prev : [...prev, { assetId: a.id, trimStart: 0, trimEnd: Number(a.durationSec) || 0, label: a.originalName || file.name, url: a.url, durationSec: a.durationSec }]));
          setSelectedIndex((i) => (i < 0 ? clips.length : i));
        } else {
          setAudios((prev) => [a, ...prev.filter((x) => x.id !== a.id)]);
          setAudio({ assetId: a.id, volume: 1 });
        }
        toast.ok(`${file.name} enviado.`);
      }
    } catch (err) { toast.error(errorMessage(err)); } finally {
      setUploading(false); setUploadPct(0);
      if (videoInput.current) videoInput.current.value = '';
      if (audioInput.current) audioInput.current.value = '';
    }
  }

  function addClip(asset: Asset) {
    if (clips.some((c) => c.assetId === asset.id)) { toast.error('Este vídeo já está na linha do tempo.'); return; }
    setClips((prev) => [...prev, { assetId: asset.id, trimStart: 0, trimEnd: Number(asset.durationSec) || 0, label: asset.originalName || 'Vídeo', url: asset.url, durationSec: asset.durationSec }]);
    setSelectedIndex(clips.length);
  }

  function updateClip(index: number, patch: Partial<Clip>) {
    setClips((prev) => prev.map((c, i) => (i === index ? { ...c, ...patch } : c)));
  }
  function removeClip(index: number) {
    setClips((prev) => prev.filter((_, i) => i !== index));
    setSelectedIndex(-1);
    setPlaying(false);
  }
  function moveClip(index: number, dir: -1 | 1) {
    const target = index + dir;
    if (target < 0 || target >= clips.length) return;
    setClips((prev) => {
      const next = [...prev];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
    setSelectedIndex(target);
  }

  const selected = selectedIndex >= 0 ? clips[selectedIndex] : null;

  const clipDuration = (c: Clip) => {
    const end = Number(c.trimEnd) || Number(c.durationSec) || 0;
    return Math.max(0, end - (Number(c.trimStart) || 0));
  };
  const totalDuration = useMemo(() => clips.reduce((sum, c) => sum + clipDuration(c), 0), [clips]);

  const currentPlayable = selected?.url || (clips[0]?.url ?? null);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    if (playing) v.play().catch(() => setPlaying(false));
    else v.pause();
  }, [playing, currentPlayable]);

  useEffect(() => {
    if (videoRef.current) videoRef.current.muted = muted;
  }, [muted, currentPlayable]);

  function addText() {
    setTexts((prev) => [...prev, { text: '', start: 0, end: Math.max(1, Math.round(totalDuration || 5)), position: 'bottom' }]);
  }

  async function render() {
    if (!clips.length) { toast.error('Adicione pelo menos um vídeo à linha do tempo.'); return; }
    if (clips.some((c) => clipDuration(c) <= 0)) { toast.error('Todos os clipes precisam ter duração final maior que zero. Ajuste os cortes.'); return; }
    const validTexts = texts.filter((t) => t.text.trim());
    if (validTexts.some((t) => t.end <= t.start)) { toast.error('Nos textos, o tempo final precisa ser maior que o inicial.'); return; }
    setRendering(true); setRenderOut(null);
    try {
      const out = await api<{ render: any }>('/editor/render', {
        method: 'POST',
        body: {
          clips: clips.map((c) => ({ assetId: c.assetId, trimStart: Number(c.trimStart) || 0, trimEnd: Number(c.trimEnd) || undefined })),
          texts: validTexts.map((t) => ({ text: t.text.trim(), start: Number(t.start) || 0, end: Number(t.end) || 0, position: t.position })),
          audio: audio ? { assetId: audio.assetId, volume: audio.volume } : undefined,
          transition,
          transitionDuration,
          resolution,
        },
      });
      setRenderOut(out.render);
      toast.ok('Vídeo editado exportado com sucesso.');
    } catch (err) { toast.error(errorMessage(err)); } finally { setRendering(false); }
  }

  const maxResAllowed = wallet?.planLimits?.maxResolution || '720p';
  const resAllowed = (r: string) => RES_OPTIONS.indexOf(r as any) <= RES_OPTIONS.indexOf(maxResAllowed as any);

  return (
    <div className="stack">
      <div className="section-head">
        <div>
          <h2>Editor de vídeos</h2>
          <p className="muted small">Linha do tempo com cortes, ordenação de cenas, textos, transições, áudio e exportação real em MP4 processada no servidor.</p>
        </div>
        <Link to="/uploads" className="btn btn-sm"><Icon name="upload" size={15} /> Gerenciar uploads</Link>
      </div>

      {error ? <ErrorBox message={error} onRetry={load} /> : null}
      {loading ? <div className="row"><Spinner label="Verificando recursos de processamento..." /></div> : null}

      {caps && !caps.ffmpeg ? (
        <div className="alert warn">
          <div>
            <div className="alert-title">Processamento de mídia indisponível neste servidor</div>
            {caps.message} Nenhum corte, transição ou exportação será simulado: o botão de exportar fica bloqueado até o ffmpeg (e uma fonte para textos) estar disponível no servidor.
          </div>
        </div>
      ) : caps ? (
        <div className="alert info small">
          <div>
            <div className="alert-title">Processamento real disponível</div>
            {caps.message}
            {caps.fontFile ? ` Fonte para textos: ${caps.fontFile.split('/').pop()}.` : ' Textos não disponíveis: nenhuma fonte TTF encontrada no servidor.'}
          </div>
        </div>
      ) : null}

      {caps && caps.ffmpeg ? (
        <div className="editor-shell">
          <div className="card editor-preview">
            <div className="card-title"><Icon name="play" size={16} style={{ color: '#b29bff' }} /> Visualização {selected ? <span className="badge purple">{selected.label || 'Clipe selecionado'}</span> : null}</div>
            {currentPlayable ? (
              <video
                ref={videoRef}
                key={currentPlayable}
                src={currentPlayable}
                controls={false}
                playsInline
                poster=""
                onEnded={() => setPlaying(false)}
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                style={{ width: '100%', maxHeight: 380, borderRadius: 12, background: '#000' }}
              />
            ) : (
              <Empty icon="film" title="Sem clipes na linha do tempo">
                Envie vídeos ou adicione um vídeo gerado abaixo para começar a editar.
              </Empty>
            )}
            <div className="row" style={{ gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
              <button className="btn" disabled={!currentPlayable} onClick={() => setPlaying((p) => !p)}>
                <Icon name={playing ? 'pause' : 'play'} size={16} /> {playing ? 'Pausar' : 'Reproduzir'}
              </button>
              <button className="btn" disabled={!currentPlayable} onClick={() => setMuted((m) => !m)}>
                <Icon name={muted ? 'x' : 'volume'} size={16} /> {muted ? 'Ativar som' : 'Silenciar'}
              </button>
              {currentPlayable ? <span className="tiny muted">Duração total da linha do tempo: {formatDuration(totalDuration)}</span> : null}
            </div>
          </div>

          <div className="stack">
            <div className="card">
              <div className="card-title"><Icon name="upload" size={16} style={{ color: '#b29bff' }} /> Importar arquivos</div>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <button className="btn btn-primary btn-sm" onClick={() => videoInput.current?.click()} disabled={uploading}>
                  {uploading ? <Spinner label={`${uploadPct}%`} /> : <Icon name="film" size={14} />} Enviar vídeo
                </button>
                <button className="btn btn-sm" onClick={() => audioInput.current?.click()} disabled={uploading}>
                  <Icon name="volume" size={14} /> Enviar áudio
                </button>
                <input ref={videoInput} type="file" hidden multiple accept="video/mp4,video/webm,video/quicktime,video/x-matroska,.mp4,.webm,.mov,.mkv" onChange={(e) => upload('video', e.target.files)} />
                <input ref={audioInput} type="file" hidden multiple accept="audio/mpeg,audio/wav,audio/aac,audio/ogg,audio/mp4,.mp3,.wav,.aac,.ogg,.m4a" onChange={(e) => upload('audio', e.target.files)} />
              </div>
              <span className="tiny muted" style={{ display: 'block', marginTop: 6 }}>Limites de tamanho, formato e duração são validados no servidor de acordo com o seu plano.</span>
              {uploading ? <div className="progress" style={{ marginTop: 8 }}><div className="bar" style={{ width: `${uploadPct}%` }} /></div> : null}

              {videos.length ? (
                <>
                  <div className="tiny muted" style={{ marginTop: 12, marginBottom: 6 }}>Seus vídeos enviados e gerados</div>
                  <div className="row wrap" style={{ gap: 6 }}>
                    {videos.map((v) => (
                      <button key={v.id} className="chip" title={v.originalName || v.id} onClick={() => addClip(v)}>
                        + {v.originalName || v.id.slice(0, 8)}
                      </button>
                    ))}
                  </div>
                </>
              ) : <p className="tiny muted" style={{ marginTop: 10 }}>Você ainda não enviou vídeos. Os vídeos gerados na VisionAI também ficam disponíveis em Gerenciar uploads e podem ser adicionados aqui.</p>}
            </div>

            <div className="card">
              <div className="card-title"><Icon name="film" size={16} style={{ color: '#b29bff' }} /> Linha do tempo ({clips.length} clipe{clips.length === 1 ? '' : 's'})</div>
              {clips.length === 0 ? (
                <p className="small muted">Nenhum clipe. Adicione vídeos acima para montar a linha do tempo.</p>
              ) : (
                <div className="stack" style={{ gap: 8 }}>
                  {clips.map((c, i) => (
                    <div key={`${c.assetId}-${i}`} className={`timeline-clip${selectedIndex === i ? ' active' : ''}`} onClick={() => setSelectedIndex(i)}>
                      <div className="row between">
                        <div className="row" style={{ gap: 8, minWidth: 0 }}>
                          <span className="badge purple">{i + 1}</span>
                          <strong className="small" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.label || c.assetId.slice(0, 8)}</strong>
                          <span className="tiny muted">{formatDuration(clipDuration(c))}</span>
                        </div>
                        <div className="row" style={{ gap: 4 }}>
                          <button className="btn btn-ghost btn-sm" onClick={(e) => { e.stopPropagation(); moveClip(i, -1); }} disabled={i === 0} aria-label="Mover para cima"><Icon name="arrowUp" size={13} /></button>
                          <button className="btn btn-ghost btn-sm" onClick={(e) => { e.stopPropagation(); moveClip(i, 1); }} disabled={i === clips.length - 1} aria-label="Mover para baixo"><Icon name="arrowDown" size={13} /></button>
                          <button className="btn btn-ghost btn-sm" onClick={(e) => { e.stopPropagation(); removeClip(i); }} aria-label="Remover clipe"><Icon name="trash" size={13} /></button>
                        </div>
                      </div>
                      <div className="row" style={{ gap: 10, marginTop: 6 }}>
                        <div className="field grow" style={{ minWidth: 120 }}>
                          <label htmlFor={`clip-start-${i}`}>Início (s)</label>
                          <input
                            id={`clip-start-${i}`}
                            type="number"
                            className="input"
                            min={0}
                            step={0.1}
                            value={Number(c.trimStart) || 0}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => {
                              const start = Math.max(0, Number(e.target.value) || 0);
                              const dur = Number(c.durationSec) || 0;
                              const end = Math.min(Number(c.trimEnd) || dur || start + 1, dur || start + 1);
                              updateClip(i, { trimStart: Math.min(start, Math.max(0, end - 0.1)) });
                            }}
                          />
                        </div>
                        <div className="field grow" style={{ minWidth: 120 }}>
                          <label htmlFor={`clip-end-${i}`}>Fim (s)</label>
                          <input
                            id={`clip-end-${i}`}
                            type="number"
                            className="input"
                            min={0}
                            step={0.1}
                            value={Number(c.trimEnd) || 0}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => updateClip(i, { trimEnd: Math.max(0, Number(e.target.value) || 0) })}
                          />
                        </div>
                        <div className="field" style={{ minWidth: 90 }}>
                          <label>&nbsp;</label>
                          <span className="input" style={{ display: 'flex', alignItems: 'center' }}>{formatDuration(c.durationSec)}</span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {caps && caps.ffmpeg ? (
        <div className="grid grid-2">
          <div className="card">
            <div className="row between">
              <div className="card-title" style={{ margin: 0 }}><Icon name="type" size={16} style={{ color: '#b29bff' }} /> Textos na tela</div>
              <button className="btn btn-sm" onClick={addText} disabled={!caps.textOverlay}><Icon name="plus" size={13} /> Adicionar texto</button>
            </div>
            {!caps.textOverlay ? <div className="alert warn small" style={{ marginTop: 8 }}>Textos sobrepostos indisponíveis: nenhuma fonte TTF foi encontrada no servidor.</div> : null}
            {texts.length === 0 ? <p className="small muted" style={{ marginTop: 8 }}>Nenhum texto adicionado. Você pode inserir títulos com tempo de início e fim.</p> : null}
            <div className="stack" style={{ gap: 8, marginTop: 8 }}>
              {texts.map((t, i) => (
                <div key={i} className="card flat">
                  <div className="row between">
                    <strong className="small">Texto {i + 1}</strong>
                    <button className="btn btn-ghost btn-sm" onClick={() => setTexts((prev) => prev.filter((_, x) => x !== i))} aria-label="Remover texto"><Icon name="trash" size={13} /></button>
                  </div>
                  <input className="input" style={{ marginTop: 6 }} maxLength={120} placeholder="Texto exibido no vídeo" value={t.text} onChange={(e) => setTexts((prev) => prev.map((x, xi) => (xi === i ? { ...x, text: e.target.value } : x)))} />
                  <div className="row" style={{ gap: 8, marginTop: 6 }}>
                    <div className="field grow"><label>Início (s)</label><input type="number" className="input" min={0} step={0.1} value={t.start} onChange={(e) => setTexts((prev) => prev.map((x, xi) => (xi === i ? { ...x, start: Number(e.target.value) || 0 } : x)))} /></div>
                    <div className="field grow"><label>Fim (s)</label><input type="number" className="input" min={0} step={0.1} value={t.end} onChange={(e) => setTexts((prev) => prev.map((x, xi) => (xi === i ? { ...x, end: Number(e.target.value) || 0 } : x)))} /></div>
                    <div className="field grow"><label>Posição</label>
                      <select className="select" value={t.position} onChange={(e) => setTexts((prev) => prev.map((x, xi) => (xi === i ? { ...x, position: e.target.value as TextItem['position'] } : x)))}>
                        <option value="top">Topo</option><option value="center">Centro</option><option value="bottom">Base</option>
                      </select>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="card">
            <div className="card-title"><Icon name="sliders" size={16} style={{ color: '#b29bff' }} /> Transições, áudio e exportação</div>
            <div className="grid grid-2">
              <div className="field">
                <label htmlFor="ed-trans">Transição entre cenas</label>
                <select id="ed-trans" className="select" value={transition} onChange={(e) => setTransition(e.target.value as 'none' | 'fade')}>
                  <option value="fade">Fade (escurecer e clarear)</option>
                  <option value="none">Corte direto</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="ed-transdur">Duração da transição (s)</label>
                <input id="ed-transdur" type="number" className="input" min={0.2} max={2} step={0.1} value={transitionDuration} disabled={transition === 'none'} onChange={(e) => setTransitionDuration(Math.min(2, Math.max(0.2, Number(e.target.value) || 0.5)))} />
              </div>
              <div className="field">
                <label htmlFor="ed-audio">Trilha de áudio</label>
                <select id="ed-audio" className="select" value={audio?.assetId || ''} onChange={(e) => setAudio(e.target.value ? { assetId: e.target.value, volume: audio?.volume ?? 1 } : null)} disabled={!caps.audioMix}>
                  <option value="">Sem áudio adicional</option>
                  {audios.map((a) => <option key={a.id} value={a.id}>{a.originalName || a.id.slice(0, 8)} ({formatDuration(a.durationSec)})</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="ed-vol">Volume da trilha ({Math.round((audio?.volume ?? 1) * 100)}%)</label>
                <input id="ed-vol" type="range" min={0} max={1.5} step={0.05} value={audio?.volume ?? 1} disabled={!audio || !caps.audioMix} onChange={(e) => setAudio((a) => (a ? { ...a, volume: Number(e.target.value) } : a))} />
              </div>
              <div className="field">
                <label htmlFor="ed-res">Resolução de exportação</label>
                <select id="ed-res" className="select" value={resolution} onChange={(e) => setResolution(e.target.value)}>
                  {RES_OPTIONS.map((r) => <option key={r} value={r} disabled={!resAllowed(r)}>{r.toUpperCase()}{resAllowed(r) ? '' : ' (acima do seu plano)'}</option>)}
                </select>
                <span className="tiny muted">Limite do seu perfil: {String(maxResAllowed).toUpperCase()}.</span>
              </div>
              <div className="field">
                <label>Processamento</label>
                <div className="small muted">Cortes: {caps.trim ? 'sim' : 'não'} · Ordenação: {caps.concat ? 'sim' : 'não'} · Fade: {caps.transitionFade ? 'sim' : 'não'} · Áudio: {caps.audioMix ? 'sim' : 'não'} · MP4: {caps.exportMp4 ? 'sim' : 'não'}</div>
              </div>
            </div>

            <div className="row" style={{ marginTop: 12, flexWrap: 'wrap' }}>
              <button className="btn btn-primary" disabled={rendering || !clips.length || !caps.exportMp4} onClick={render}>
                {rendering ? <Spinner label="Processando com ffmpeg..." /> : <Icon name="download" size={16} />} Exportar vídeo (MP4)
              </button>
              <span className="tiny muted">O arquivo é gerado no servidor via ffmpeg e salvo com segurança na sua conta.</span>
            </div>

            {renderOut ? (
              <div className="stack" style={{ marginTop: 12 }}>
                <div className="alert ok small">
                  <div>
                    <div className="alert-title">Exportação concluída</div>
                    {renderOut.clips} clipe(s), {renderOut.texts} texto(s), {renderOut.resolution?.toUpperCase()}, {formatDuration(renderOut.durationSec)}{renderOut.hasAudio ? ', com trilha de áudio' : ''}.
                  </div>
                </div>
                {renderOut.url ? (
                  <>
                    <video src={renderOut.url} controls playsInline style={{ width: '100%', borderRadius: 12, background: '#000', maxHeight: 300 }} />
                    <button className="btn btn-primary btn-sm" onClick={() => downloadWithAuth(renderOut.url, `visionai-edit-${renderOut.assetId?.slice(0, 6) || 'final'}.mp4`)}>
                      <Icon name="download" size={14} /> Baixar MP4
                    </button>
                  </>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {caps && !caps.ffmpeg ? (
        <div className="card">
          <div className="card-title"><Icon name="info" size={16} style={{ color: '#b29bff' }} /> O que o editor faz</div>
          <ul className="small muted" style={{ paddingLeft: 18, lineHeight: 1.8 }}>
            <li>Monta uma linha do tempo com vários clipes, reordenando cenas e cortando início e fim de cada um.</li>
            <li>Insere textos com tempo de início, fim e posição.</li>
            <li>Aplica transição fade entre cenas e mistura uma trilha de áudio com volume ajustável.</li>
            <li>Exporta em MP4 (H.264) com resolução limitada pelo seu plano.</li>
            <li>As operações foram implementadas com ffmpeg real; enquanto o servidor não tiver ffmpeg disponível, a exportação fica bloqueada e nada é simulado.</li>
          </ul>
        </div>
      ) : null}
    </div>
  );
}

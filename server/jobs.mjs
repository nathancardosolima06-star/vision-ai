// Fila assíncrona de geração: validação → reserva de créditos → envio ao provedor real →
// acompanhamento real de status → conclusão (confirma cobrança) ou falha (estorno).
import { all, get, run, tx, uid, nowIso } from './db.mjs';
import { effectiveLimits, resolutionRank, RESOLUTION_ORDER, getPlan } from './plans.mjs';
import { isSpecialAccount, loadUserById, logAdminAction } from './auth.mjs';
import {
  computeGenerationCost, reserveCredits, confirmCharge, refundReservation,
  resolvePlanState, CreditError,
} from './credits.mjs';
import { getModelWithProvider, adapterFor } from './models.mjs';
import { buildVideoPrompt } from './prompt.mjs';
import {
  screenPrompt, MODES, MODE_LABELS, findOption, CAMERA_MOVEMENTS, CAMERA_ANGLES, LIGHTING, SPEEDS, ASPECT_RATIOS,
} from './catalog.mjs';
import { assetFilePath, saveGeneratedAsset, publicAssetUrl } from './media.mjs';

export class HttpError extends Error {
  constructor(status, message, code = null, details = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const MAX_CHARACTERS = 5;
const POLL_TIMEOUT_MS = 45 * 60 * 1000;
const JOB_MAX_ATTEMPTS = 4;
const EMPTY_RESULT = {
  empty: {
    ok: false, reason: 'generation_not_available',
    message: 'A geração real de vídeo ainda não está disponível: nenhum provedor de vídeo está configurado no servidor. Configure OPENAI_API_KEY (OpenAI Sora) ou FAL_KEY (fal.ai) em Settings → Environment variables. Nenhum crédito foi descontado.',
  },
};

const parseJson = (v, fallback) => {
  try {
    return v ? JSON.parse(v) : fallback;
  } catch {
    return fallback;
  }
};

/** Valida todos os parâmetros de uma geração contra plano, modelo e provedor. */
export function validatePayload(user, payload = {}) {
  const mode = String(payload.mode || '');
  if (!MODES.includes(mode)) throw new HttpError(400, 'Modalidade de geração inválida.');

  const special = isSpecialAccount(user);
  const state = resolvePlanState(user);
  const limits = effectiveLimits(state.planId, special);

  const modelId = String(payload.modelId || '');
  if (!modelId) throw new HttpError(400, 'Selecione um modelo de IA.');
  const found = getModelWithProvider(modelId);
  if (!found || !found.model || !found.provider) throw new HttpError(400, 'Modelo de IA não encontrado.');
  const { model, provider } = found;
  const adapter = adapterFor(provider.kind);

  if (provider.status === 'disabled') {
    throw new HttpError(503, `O provedor ${provider.name} está desativado no momento pelo administrador.`, 'provider_disabled');
  }
  if (!adapter) {
    throw new HttpError(503, `Não há adaptador implementado para o provedor ${provider.name}.`, 'provider_unsupported');
  }
  const runtime = process.env.VISIONAI_TEST_PROVIDER === '1' && provider.kind === 'test_provider';
  if (provider.status !== 'active' && !runtime) {
    const envs = (provider.required_env || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .join(' ou ');
    if (provider.status === 'unconfigured') {
      throw new HttpError(
        503,
        `A geração real está disponível apenas com um provedor de vídeo configurado. O provedor ${provider.name} ainda não foi conectado. Configure ${envs || 'as credenciais do provedor'} em Settings → Environment variables. Nenhum crédito foi descontado.`,
        'provider_unconfigured',
        { providerId: provider.id, providerName: provider.name, requiredEnv: envs || null },
      );
    }
    throw new HttpError(503, `O provedor ${provider.name} está temporariamente desativado (${provider.status === 'exhausted' ? 'sem saldo/cota' : provider.status}). Escolha outro modelo ou tente novamente mais tarde. Nenhum crédito foi descontado.`, 'provider_unavailable', { providerId: provider.id });
  }
  if (model.status !== 'active') throw new HttpError(400, `O modelo ${model.name} está desativado.`);
  if (!model.modalities.includes(mode)) {
    throw new HttpError(400, `O modelo ${model.name} não suporta ${MODE_LABELS[mode]}. Modalidades suportadas: ${model.modalities.map((m) => MODE_LABELS[m] || m).join(', ')}.`);
  }
  if (mode === 'video_to_video' && !model.supportsVideoInput) {
    throw new HttpError(400, `O modelo ${model.name} não suporta transformação de vídeo (vídeo para vídeo). Escolha um modelo compatível.`, 'video_input_unsupported');
  }
  if (mode === 'image_to_video' && !model.supportsReferenceImages) {
    throw new HttpError(400, `O modelo ${model.name} não suporta imagem de referência. Escolha um modelo com suporte a referência visual.`);
  }

  // Resolução: respeita plano, conta especial e capacidade real do modelo.
  const modelRes = (model.resolutions || []).filter((r) => RESOLUTION_ORDER.includes(r));
  const planCap = RESOLUTION_ORDER[Math.min(resolutionRank(limits.maxResolution), RESOLUTION_ORDER.length - 1)];
  const allowedRes = modelRes.filter((r) => resolutionRank(r) <= resolutionRank(planCap)).sort((a, b) => resolutionRank(b) - resolutionRank(a));
  if (!allowedRes.length) {
    throw new HttpError(400, `O modelo ${model.name} não oferece resoluções compatíveis com o limite de ${planCap} do seu perfil.`);
  }
  let resolution = payload.resolution ? String(payload.resolution).toLowerCase() : allowedRes[0];
  if (payload.resolution && !modelRes.includes(resolution)) {
    throw new HttpError(400, `Resolução ${resolution} não suportada pelo modelo ${model.name}. Disponíveis: ${modelRes.join(', ')}.`);
  }
  if (resolutionRank(resolution) > resolutionRank(planCap)) {
    throw new HttpError(402, `Resolução ${resolution} não está incluída no seu perfil (máximo ${planCap}).`, 'resolution_limit', { required: resolution, maxResolution: planCap });
  }

  // Duração: interseção entre duração máxima do perfil e capacidade real do modelo.
  const maxDur = Math.min(limits.maxDurationSec, model.maxDurationSec || limits.maxDurationSec);
  const allowedDurations = (model.durations || []).filter((d) => d > 0 && d <= maxDur).sort((a, b) => a - b);
  if (!allowedDurations.length) {
    throw new HttpError(400, `O modelo ${model.name} não oferece durações compatíveis com o limite de ${maxDur}s do seu perfil.`);
  }
  let durationSec = payload.durationSec != null && payload.durationSec !== '' ? Math.round(Number(payload.durationSec)) : allowedDurations[0];
  if (!Number.isFinite(durationSec) || !allowedDurations.includes(durationSec)) {
    throw new HttpError(
      400,
      `Duração de ${Number.isFinite(durationSec) ? durationSec : '?'}s não suportada. O modelo ${model.name} oferece ${allowedDurations.join(', ')}s e o limite do seu perfil é ${maxDur}s.`,
      availabilityHints ? undefined : undefined,
    );
  }

  const aspectRatio = ASPECT_RATIOS.some((a) => a.id === payload.aspectRatio) ? payload.aspectRatio : '16:9';
  const cameraMovement = findOption(CAMERA_MOVEMENTS, payload.cameraMovement)?.id || null;
  const cameraAngle = findOption(CAMERA_ANGLES, payload.cameraAngle)?.id || null;
  const lighting = findOption(LIGHTING, payload.lighting)?.id || null;
  const speed = findOption(SPEEDS, payload.speed)?.id || null;
  const quality = ['standard', 'high'].includes(payload.quality) ? payload.quality : 'standard';

  // Descrição e triagem de segurança de conteúdo.
  const prompt = String(payload.prompt || '').trim();
  const negativePrompt = String(payload.negativePrompt || '').trim();
  if (prompt.length > 4000) throw new HttpError(400, 'A descrição deve ter no máximo 4000 caracteres.');
  if (mode !== 'image_to_video' && prompt.length < 3) {
    throw new HttpError(400, 'Descreva a cena ou a transformação desejada (mínimo de 3 caracteres).');
  }
  if (negativePrompt.length > 1500) throw new HttpError(400, 'O prompt negativo deve ter no máximo 1500 caracteres.');
  for (const [label, text] of [['Descrição', prompt], ['Prompt negativo', negativePrompt]]) {
    const check = screenPrompt(text);
    if (!check.ok) {
      throw new HttpError(422, `${label} bloqueado pela política de conteúdo: ${check.reason}. Revise o texto enviado.`, 'content_policy', { category: check.category });
    }
  }

  // Estilo visual (converte em instrução real de prompt).
  let styleId = payload.styleId ? String(payload.styleId) : null;
  if (styleId) {
    const style = get('SELECT * FROM style_presets WHERE id = ? AND is_active = 1', [styleId]);
    if (!style) throw new HttpError(400, 'Estilo visual não encontrado ou inativo.');
  }

  // Personagens (biblioteca privada do usuário).
  const characterIds = Array.isArray(payload.characterIds) ? [...new Set(payload.characterIds.filter(Boolean))] : [];
  if (characterIds.length > MAX_CHARACTERS) throw new HttpError(400, `Selecione no máximo ${MAX_CHARACTERS} personagens por geração.`);
  const characters = characterIds.map((id) => get('SELECT * FROM characters WHERE id = ? AND user_id = ?', [id, user.id]));
  if (characters.some((c) => !c)) throw new HttpError(404, 'Um dos personagens selecionados não foi encontrado na sua biblioteca.');

  // Ativos de entrada (imagem/vídeo de referência).
  const assetIds = Array.isArray(payload.assetIds) ? [...new Set(payload.assetIds.filter(Boolean))] : [];
  let sourceAsset = null;
  if (mode === 'image_to_video') {
    if (!assetIds.length) throw new HttpError(400, 'Envie uma imagem de referência para a modalidade imagem para vídeo.');
    sourceAsset = get('SELECT * FROM uploaded_assets WHERE id = ? AND user_id = ?', [assetIds[0], user.id]);
    if (!sourceAsset || sourceAsset.kind !== 'image') throw new HttpError(400, 'Imagem de referência não encontrada na sua conta.');
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(sourceAsset.mime)) {
      throw new HttpError(400, 'Formato de imagem não suportado. Use PNG, JPG, JPEG ou WEBP.');
    }
  }
  if (mode === 'video_to_video') {
    if (!assetIds.length) throw new HttpError(400, 'Envie um vídeo de referência para a modalidade vídeo para vídeo.');
    sourceAsset = get('SELECT * FROM uploaded_assets WHERE id = ? AND user_id = ?', [assetIds[0], user.id]);
    if (!sourceAsset || sourceAsset.kind !== 'video') throw new HttpError(400, 'Vídeo de referência não encontrado na sua conta.');
    const uploadLimit = Math.min(limits.maxUploadDurationSec, model.maxDurationSec || limits.maxUploadDurationSec);
    if (sourceAsset.duration_sec && sourceAsset.duration_sec > uploadLimit) {
      throw new HttpError(400, `O vídeo enviado tem ${sourceAsset.duration_sec}s e excede o limite de ${uploadLimit}s aplicável ao seu perfil/modelo.`);
    }
  }

  const cost = computeGenerationCost(user, durationSec);
  const builtPrompt = buildVideoPrompt({
    mode, prompt, styleId, characters,
    params: { cameraMovement, cameraAngle, lighting, speed, aspectRatio, quality, negativePrompt },
  });

  return {
    mode, model, provider, special, planId: state.planId, limits,
    resolution, durationSec, aspectRatio, cameraMovement, cameraAngle, lighting, speed, quality,
    prompt, negativePrompt, styleId, characters, characterIds, assetIds, sourceAsset,
    cost, builtPrompt,
  };
}

function deriveTitle(prompt, mode) {
  const base = (prompt || '').replace(/\s+/g, ' ').trim();
  if (base) return base.length > 70 ? `${base.slice(0, 67)}…` : base;
  return MODE_LABELS[mode] || 'Nova geração';
}

/** Orçamento (custo final) apresentado antes de iniciar a geração. */
export function quoteGeneration(user, payload) {
  const v = validatePayload(user, payload);
  return {
    credits: v.cost.credits,
    unlimited: !!v.cost.unlimited,
    breakdown: v.cost.breakdown || null,
    model: { id: v.model.id, name: v.model.name, provider: v.provider.name },
    resolution: v.resolution,
    durationSec: v.durationSec,
    availableResolutions: v.model.resolutions,
    availableDurations: v.model.durations.filter((d) => d <= Math.min(v.limits.maxDurationSec, v.model.maxDurationSec)),
  };
}

/** Cria a geração + tarefa assíncrona, reserva créditos e envia ao provedor real. */
export function createGeneration(user, payload = {}, { baseUrl = '' } = {}) {
  const v = validatePayload(user, payload);

  const requestKey = payload.requestId ? String(payload.requestId).slice(0, 100) : null;
  if (requestKey) {
    const existing = get('SELECT * FROM generations WHERE user_id = ? AND request_key = ?', [user.id, requestKey]);
    if (existing) return { generation: existing, job: get('SELECT * FROM generation_jobs WHERE generation_id = ?', [existing.id]), duplicate: true };
  }

  const ts = nowIso();
  let projectId = payload.projectId ? String(payload.projectId) : null;
  if (projectId) {
    const own = get('SELECT id FROM projects WHERE id = ? AND user_id = ?', [projectId, user.id]);
    if (!own) throw new HttpError(404, 'Projeto não encontrado.');
  }
  const newProject = !projectId;
  const title = String(payload.title || '').trim().slice(0, 120) || deriveTitle(v.prompt, v.mode);
  if (newProject) {
    projectId = uid('prj_');
    run(
      `INSERT INTO projects (id, user_id, title, description, kind, folder, style_id, model_id, status, data_json, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      [projectId, user.id, title, v.prompt.slice(0, 240), 'generation', payload.folder ? String(payload.folder).slice(0, 60) : null, v.styleId, v.model.id, 'queued', JSON.stringify({ mode: v.mode }), ts, ts],
    );
  } else {
    run('UPDATE projects SET status = ?, updated_at = ? WHERE id = ?', ['queued', ts, projectId]);
  }

  const generationId = uid('gen_');
  const jobId = uid('job_');
  const params = {
    mode: v.mode, builtPrompt: v.builtPrompt, cameraMovement: v.cameraMovement, cameraAngle: v.cameraAngle,
    lighting: v.lighting, speed: v.speed, aspectRatio: v.aspectRatio, quality: v.quality, negativePrompt: v.negativePrompt,
    characterIds: v.characterIds, characterNames: v.characters.map((c) => c.name), assetIds: v.assetIds,
    baseUrl, requestKey, title,
  };

  try {
    tx(() => {
      run(
        `INSERT INTO generations (id, project_id, user_id, mode, prompt, style_id, character_ids_json, params_json, resolution, duration_sec, model_id, provider_id, cost_credits, status, request_key, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [generationId, projectId, user.id, v.mode, v.prompt, v.styleId, JSON.stringify(v.characterIds), JSON.stringify(params), v.resolution, v.durationSec, v.model.id, v.provider.id, v.cost.credits, 'waiting', requestKey, ts],
      );
      run(
        `INSERT INTO generation_jobs (id, generation_id, user_id, provider_id, model_id, status, attempts, max_attempts, reservation_state, created_at, updated_at, next_poll_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        [jobId, generationId, user.id, v.provider.id, v.model.id, 'waiting', 0, JOB_MAX_ATTEMPTS, 'none', ts, ts, ts],
      );
      if (!v.cost.unlimited && v.cost.credits > 0) {
        reserveCredits(user, { amount: v.cost.credits, jobId, description: `Reserva para geração "${title}"` });
        run(`UPDATE generation_jobs SET reservation_state = 'reserved' WHERE id = ?`, [jobId]);
      } else {
        run(`UPDATE generation_jobs SET reservation_state = 'special' WHERE id = ?`, [jobId]);
      }
    });
  } catch (err) {
    if (newProject) run('DELETE FROM projects WHERE id = ?', [projectId]);
    if (err instanceof CreditError) {
      run('UPDATE projects SET status = ?, updated_at = ? WHERE id = ?', [newProject ? 'draft' : 'ready', nowIso(), projectId]);
      throw new HttpError(402, err.message, 'insufficient_credits', err.details || null);
    }
    throw err;
  }

  const generation = get('SELECT * FROM generations WHERE id = ?', [generationId]);
  const job = get('SELECT * FROM generation_jobs WHERE id = ?', [jobId]);
  setImmediate(() => {
    tick().catch(() => {});
  });
  return { generation, job, duplicate: false };
}

export function serializeGeneration(g, req = null, detailed = false) {
  const params = parseJson(g.params_json, {});
  const base = {
    id: g.id,
    projectId: g.project_id,
    mode: g.mode,
    prompt: g.prompt,
    styleId: g.style_id,
    resolution: g.resolution,
    durationSec: g.duration_sec,
    modelId: g.model_id,
    providerId: g.provider_id,
    costCredits: g.cost_credits,
    status: g.status,
    progress: g.progress == null ? null : g.progress,
    resultAssetId: g.result_asset_id,
    thumbnailAssetId: g.thumbnail_asset_id,
    errorMessage: g.error_message,
    isDemo: !!g.is_demo,
    createdAt: g.created_at,
    completedAt: g.completed_at,
    resultUrl: g.result_asset_id ? `/api/assets/${g.result_asset_id}` : null,
    thumbnailUrl: g.thumbnail_asset_id ? `/api/assets/${g.thumbnail_asset_id}` : null,
  };
  if (detailed) {
    base.params = {
      aspectRatio: params.aspectRatio || null,
      cameraMovement: params.cameraMovement || null,
      cameraAngle: params.cameraAngle || null,
      lighting: params.lighting || null,
      speed: params.speed || null,
      quality: params.quality || null,
      negativePrompt: params.negativePrompt || null,
      characterIds: params.characterIds || [],
      characterNames: params.characterNames || [],
      assetIds: params.assetIds || [],
      builtPrompt: params.builtPrompt || null,
    };
  }
  return base;
}

// ---------------- Worker assíncrono ----------------
let ticking = null;

export function tick() {
  if (ticking) return ticking;
  ticking = (async () => {
    try {
      await Promise.all([submitWaitingJobs(), pollProcessingJobs(), reconcileOverduePending()]);
    } finally {
      ticking = null;
    }
  })();
  return ticking;
}

export function startWorker() {
  if (process.env.VISIONAI_DISABLE_WORKER === '1') return null;
  const interval = setInterval(() => {
    tick().catch(() => {});
  }, 4000);
  interval.unref?.();
  return interval;
}

async function submitWaitingJobs() {
  const jobs = all(`SELECT * FROM generation_jobs WHERE status = 'waiting' AND next_poll_at <= ? ORDER BY created_at ASC LIMIT 5`, [nowIso()]);
  for (const job of jobs) {
    await processSubmit(job).catch(() => {});
  }
}

async function processSubmit(job) {
  const generation = get('SELECT * FROM generations WHERE id = ?', [job.generation_id]);
  const provider = get('SELECT * FROM ai_providers WHERE id = ?', [job.provider_id]);
  const model = get('SELECT * FROM ai_models WHERE id = ?', [job.model_id]);
  if (!generation || !provider || !model) {
    await failJob(job, generation, 'Registro de geração, modelo ou provedor não encontrado.');
    return;
  }
  const adapter = adapterFor(provider.kind);
  const params = parseJson(generation.params_json, {});
  const ts = nowIso();
  run(`UPDATE generation_jobs SET status = 'submitting', attempts = attempts + 1, updated_at = ? WHERE id = ? AND status = 'waiting'`, [ts, job.id]);
  const claimed = get('SELECT * FROM generation_jobs WHERE id = ?', [job.id]);
  if (claimed.status !== 'submitting') return;
  run(`UPDATE generations SET status = 'submitting' WHERE id = ?`, [generation.id]);

  if (!adapter) {
    await failJob(claimed, generation, `Provedor ${provider.name} sem adaptador implementado.`);
    return;
  }

  const runtimeMode = provider.kind === 'test_provider';
  let input = null;
  if (generation.mode !== 'text_to_video') {
    const assetId = (params.assetIds || [])[0];
    const asset = assetId ? get('SELECT * FROM uploaded_assets WHERE id = ? AND user_id = ?', [assetId, generation.user_id]) : null;
    if (!asset) {
      await failJob(claimed, generation, 'Ativo de entrada não encontrado para envio ao provedor.');
      return;
    }
    input = { path: assetFilePath(asset), mime: asset.mime, filename: asset.original_name, size: asset.size };
  }

  try {
    const submitted = await adapter.submit({
      model, provider, generation, params, input,
      prompt: params.builtPrompt || generation.prompt,
      resolution: generation.resolution,
      durationSec: generation.duration_sec,
      aspectRatio: params.aspectRatio,
      publicBaseUrl: params.baseUrl || '',
    });
    const t2 = nowIso();
    run(
      `UPDATE generation_jobs SET status = 'processing', remote_id = ?, remote_status = ?, remote_url_json = ?, submit_response_json = ?, last_error = NULL, updated_at = ?, next_poll_at = ?, poll_started_at = ? WHERE id = ?`,
      [submitted.remoteId, submitted.status || 'processing', JSON.stringify(submitted.statusUrl ? { statusUrl: submitted.statusUrl, responseUrl: submitted.responseUrl || null } : null), JSON.stringify(submitted.raw || null), t2, new Date(Date.now() + 5000).toISOString(), t2, claimed.id],
    );
    const upd = `UPDATE generations SET status = ? WHERE id = ? AND status IN ('waiting','submitting')`;
    run(upd, [submitted.status === 'completed' && submitted.resultUrl ? 'processing' : 'processing', generation.id]);
    if (submitted.status === 'completed' && submitted.resultUrl) {
      await handleCompleted(job, generation, submitted.resultUrl);
    }
  } catch (err) {
    const message = err?.message || 'Falha ao enviar a tarefa ao provedor.';
    const retryable = !!err?.retryable && Number(claimed.attempts || 0) < Number(claimed.max_attempts || JOB_MAX_ATTEMPTS);
    if (provider.kind === 'test_provider' && process.env.VISIONAI_TEST_PROVIDER !== '1') {
      await failJob(claimed, generation, 'Provedor de teste bloqueado: VISIONAI_TEST_PROVIDER não está ativo.');
      return;
    }
    if (err?.code === 'PROVIDER_NO_CREDITS') {
      flagProviderExhausted(provider, message);
      await failJob(claimed, generation, `Provedor ${provider.name} sem saldo ou cota de API: ${message}`);
      return;
    }
    if (retryable) {
      run(`UPDATE generation_jobs SET status = 'waiting', last_error = ?, updated_at = ?, next_poll_at = ? WHERE id = ?`, [message, nowIso(), new Date(Date.now() + 5000 * Number(claimed.attempts || 1)).toISOString(), claimed.id]);
      run(`UPDATE generations SET status = 'waiting' WHERE id = ?`, [generation.id]);
      return;
    }
    await failJob(claimed, generation, err?.statusCode === 401 || err?.statusCode === 403 ? `Falha de autenticação no provedor ${provider.name}: verifique a chave de API configurada.` : message, err);
  }
}

async function pollProcessingJobs() {
  const jobs = all(`SELECT * FROM generation_jobs WHERE status = 'processing' AND next_poll_at <= ? ORDER BY updated_at ASC LIMIT 8`, [nowIso()]);
  for (const job of jobs) {
    await pollJob(job).catch(() => {});
  }
}

async function pollJob(job) {
  const generation = get('SELECT * FROM generations WHERE id = ?', [job.generation_id]);
  const provider = get('SELECT * FROM ai_providers WHERE id = ?', [job.provider_id]);
  const model = get('SELECT * FROM ai_models WHERE id = ?', [job.model_id]);
  if (!generation || !provider || !model) return;
  const adapter = adapterFor(provider.kind);
  if (!adapter) return;
  const params = parseJson(generation.params_json, {});
  const remote = parseJson(job.remote_url_json, {});
  const attempts = Number(job.attempts || 0);

  if (Date.now() - new Date(job.poll_started_at || job.created_at).getTime() > POLL_TIMEOUT_MS) {
    await failJob(job, generation, 'Tempo limite de acompanhamento excedido: o provedor não confirmou a conclusão da geração. Créditos estornados.');
    return;
  }

  let result;
  try {
    result = await adapter.poll({ model, provider, job, remote, generation, params, apiKey: provider.api_key_ref || null });
  } catch (err) {
    const message = err?.message || 'Falha ao consultar o provedor.';
    const retryable = !!err?.retryable;
    const nextAttempts = attempts + 1;
    if (retryable && nextAttempts < Number(job.max_attempts || JOB_MAX_ATTEMPTS)) {
      run(`UPDATE generation_jobs SET attempts = ?, last_error = ?, updated_at = ?, next_poll_at = ? WHERE id = ?`, [nextAttempts, message, nowIso(), new Date(Date.now() + 5000 * nextAttempts).toISOString(), job.id]);
      return;
    }
    if (err?.code === 'PROVIDER_NO_CREDITS') flagProviderExhausted(provider, message);
    await failJob(job, generation, message, err);
    return;
  }

  if (result.status === 'completed' && result.resultUrl) {
    await handleCompleted(job, generation, result.resultUrl, result.raw || null);
    return;
  }
  if (result.status === 'failed' || result.status === 'canceled') {
    await failJob(job, generation, result.error || (result.status === 'canceled' ? 'Geração cancelada pelo provedor.' : 'O provedor informou que a geração falhou.'), null, result.status === 'canceled');
    return;
  }
  const progress = Number.isFinite(result.progress) ? Math.max(0, Math.min(100, Math.round(result.progress))) : null;
  run(
    `UPDATE generation_jobs SET attempts = 0, last_error = NULL, remote_status = ?, progress = ?, updated_at = ?, next_poll_at = ? WHERE id = ?`,
    [result.status || 'processing', progress, nowIso(), new Date(Date.now() + 6000).toISOString(), job.id],
  );
  // Nunca inventa progresso: só registra o que o provedor informou.
  run(`UPDATE generations SET status = 'processing', progress = ? WHERE id = ?`, [progress, generation.id]);
}

async function handleCompleted(job, generation, resultUrl, raw = null) {
  const provider = get('SELECT * FROM ai_providers WHERE id = ?', [job.provider_id]);
  const adapter = adapterFor(provider?.kind);
  let bytes = null;
  let mime = 'video/mp4';
  try {
    const file = await adapter.fetchResult({ url: resultUrl, provider });
    bytes = file.bytes;
    mime = file.mime || mime;
  } catch (err) {
    if (err?.retryable) {
      const ts = nowIso();
      run(`UPDATE generation_jobs SET attempts = attempts + 1, last_error = ?, updated_at = ?, next_poll_at = ? WHERE id = ?`, [err.message, ts, new Date(Date.now() + 8000).toISOString(), job.id]);
      return;
    }
    // Provedor confirmou a conclusão, mas o resultado não pôde ser baixado → falha atribuível ao provedor/infra → estorna.
    await failJob(job, generation, `Geração concluída no provedor, porém o download do resultado falhou: ${err?.message || 'erro desconhecido'}. Créditos estornados.`, err);
    return;
  }
  if (!bytes || bytes.length === 0) {
    await failJob(job, generation, 'O provedor retornou um arquivo de vídeo vazio. Créditos estornados.');
    return;
  }
  let asset;
  try {
    asset = saveGeneratedAsset({ userId: generation.user_id, bytes, mime, originalName: `visionai-${generation.id}.mp4`, kind: 'video' });
  } catch (err) {
    await failJob(job, generation, `Falha ao armazenar o resultado: ${err.message}. Créditos estornados.`, err);
    return;
  }
  const ts = nowIso();
  const user = loadUserById(generation.user_id);
  tx(() => {
    run(`UPDATE generations SET status = 'completed', result_asset_id = ?, progress = NULL, completed_at = ?, error_message = NULL WHERE id = ?`, [asset.id, ts, generation.id]);
    run(`UPDATE generation_jobs SET status = 'completed', remote_status = 'completed', progress = NULL, remote_result_json = ?, updated_at = ? WHERE id = ?`, [JSON.stringify({ resultUrl: raw?.resultUrl || null, status: raw?.status || 'completed' }), ts, job.id]);
    run(`UPDATE projects SET status = 'ready', updated_at = ? WHERE id = ?`, [ts, generation.project_id]);
    if (user && job.reservation_state === 'reserved') {
      confirmCharge(user, job.id);
      run(`UPDATE generation_jobs SET reservation_state = 'charged' WHERE id = ?`, [job.id]);
    }
  });
}

async function failJob(job, generation, message, err = null, canceled = false) {
  const ts = nowIso();
  const user = loadUserById(generation?.user_id || job.user_id);
  try {
    tx(() => {
      run(`UPDATE generation_jobs SET status = ?, last_error = ?, submit_response_json = COALESCE(?, submit_response_json), updated_at = ? WHERE id = ?`, [canceled ? 'canceled' : 'failed', message, err ? JSON.stringify({ statusCode: err.statusCode || null, error: err.message }) : null, ts, job.id]);
      if (generation) {
        run(`UPDATE generations SET status = ?, error_message = ?, progress = NULL WHERE id = ?`, [canceled ? 'canceled' : 'failed', String(message).slice(0, 500), generation.id]);
        run(`UPDATE projects SET status = ?, updated_at = ? WHERE id = ?`, ['failed', ts, generation.project_id]);
      }
      if (user && job.reservation_state === 'reserved') {
        const refund = refundReservation(user, job.id, `Estorno: ${message}`);
        run(`UPDATE generation_jobs SET reservation_state = ?, updated_at = ? WHERE id = ?`, [refund?.refunded ? 'refunded' : 'none', ts, job.id]);
      }
      if (user && !isSpecialAccount(user) && Number(job.attempts || 0) > 0) {
        // Nenhum desconto além da reserva.
      }
    });
  } catch {
    // Se o registro falhar, o estorno permanece pendente para reconciliação manual.
  }
  logAdminAction(null, canceled ? 'geracao_cancelada' : 'geracao_falhou', generation?.user_id || job.user_id, {
    generationId: generation?.id || null, jobId: job.id, message: String(message).slice(0, 300), providerId: job.provider_id, modelId: job.model_id,
  });
}

/** Tarefas que o provedor aceitou mas cujo webhook/consulta nunca confirmou conclusão:
 *  após o timeout, o estorno é garantido. */
async function reconcileOverduePending() {
  const overdue = all(`SELECT * FROM generation_jobs WHERE status = 'processing' AND poll_started_at IS NOT NULL AND poll_started_at <= ?`, [new Date(Date.now() - POLL_TIMEOUT_MS).toISOString()]);
  for (const job of overdue) {
    const generation = get('SELECT * FROM generations WHERE id = ?', [job.generation_id]);
    await failJob(job, generation, 'Tempo limite excedido sem confirmação do provedor. Créditos estornados.');
  }
}

function flagProviderExhausted(provider, message) {
  if (provider?.kind !== 'openai_video' && provider?.kind !== 'fal_queue') return;
  run(`UPDATE ai_providers SET status = 'exhausted', updated_at = ? WHERE id = ?`, [nowIso(), provider.id]);
  run(`UPDATE ai_providers SET capabilities_json = json_set(COALESCE(capabilities_json,'{}'), '$.last_error', ?) WHERE id = ?`, [String(message).slice(0, 300), provider.id]);
  run(`UPDATE ai_providers SET capabilities_json = json_set(COALESCE(capabilities_json,'{}'), '$.exhausted_at', ?) WHERE id = ?`, [nowIso(), provider.id]);
  logAdminAction(null, 'provedor_sem_saldo', provider.id, { message: String(message).slice(0, 300) });
}

export function cancelGenerationJob(generationId, userId = null) {
  const generation = get('SELECT * FROM generations WHERE id = ?', [generationId]);
  if (!generation || (userId && generation.user_id !== userId)) throw new HttpError(404, 'Geração não encontrada.');
  if (!['waiting', 'submitting', 'processing'].includes(generation.status)) {
    throw new HttpError(400, 'Esta geração já foi finalizada e não pode ser cancelada.');
  }
  const job = get('SELECT * FROM generation_jobs WHERE generation_id = ?', [generationId]);
  return { generation, job };
}

/** Reprocessa jobs órfãos de um reinício do servidor (que estavam em submitting). */
export async function recoverInterruptedJobs() {
  const stuck = all(`SELECT * FROM generation_jobs WHERE status = 'submitting' AND updated_at <= ?`, [new Date(Date.now() - 120000).toISOString()]);
  for (const job of stuck) {
    const generation = get('SELECT * FROM generations WHERE id = ?', [job.generation_id]);
    const provider = get('SELECT * FROM ai_providers WHERE id = ?', [job.provider_id]);
    // Se o provedor chegou a receber a tarefa, não há remote_id salvo → falha com estorno seguro.
    await failJob(job, generation, `Envio interrompido antes da confirmação do provedor ${provider?.name || ''}. Créditos estornados.`);
  }
}

export { EMPTY_RESULT, parseJson };

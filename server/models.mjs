// AI MODEL MANAGER — camada comum sobre provedores de geração de vídeo.
// Cada provedor tem um adaptador independente; o restante da aplicação fala apenas
// com a interface comum (submit / poll). Nenhum endpoint é inventado: os adaptadores
// usam as APIs oficiais documentadas de cada provedor.
import { all, get, run, uid, nowIso } from './db.mjs';

const API_TIMEOUT_MS = 30000;

async function fetchJson(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || API_TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!res.ok) {
      const message = json?.error?.message || json?.message || json?.detail || text?.slice(0, 300) || `HTTP ${res.status}`;
      const err = new Error(`${res.status} ${String(message)}`);
      err.status = res.status;
      err.retryable = res.status === 429 || res.status >= 500;
      throw err;
    }
    return json;
  } catch (err) {
    if (err.name === 'AbortError') {
      const e = new Error('Tempo limite excedido ao comunicar com o provedor.');
      e.retryable = true;
      throw e;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function parseJson(value, fallback) {
  if (!value) return fallback;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

// ---------------- Adaptador OpenAI Videos (Sora) ----------------
// API oficial: POST /v1/videos (multipart), GET /v1/videos/{id}, GET /v1/videos/{id}/content
const openaiAdapter = {
  kind: 'openai_video',
  async submit(ctx) {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) throw new Error('OPENAI_API_KEY não configurada.');
    const mapping = ctx.mapping || {};
    const size =
      mapping.sizes?.[ctx.resolution]?.[ctx.aspectRatio] ||
      mapping.sizes?.['720p']?.['16:9'] ||
      '1280x720';
    const form = new FormData();
    form.append('model', mapping.model || 'sora-2');
    form.append('prompt', ctx.prompt);
    form.append('seconds', String(ctx.durationSec));
    form.append('size', size);
    if (ctx.imageBytes) {
      form.append('input_reference', new Blob([ctx.imageBytes], { type: ctx.imageMime || 'image/png' }), ctx.imageName || 'referencia.png');
    }
    const json = await fetchJson('https://api.openai.com/v1/videos', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
      timeoutMs: 60000,
    });
    return { providerJobId: json.id, raw: json };
  },
  async poll(ctx) {
    const apiKey = process.env.OPENAI_API_KEY;
    const json = await fetchJson(`https://api.openai.com/v1/videos/${encodeURIComponent(ctx.providerJobId)}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const status = String(json.status || '');
    if (status === 'completed') {
      const controller = new AbortController();
      const res = await fetch(`https://api.openai.com/v1/videos/${encodeURIComponent(ctx.providerJobId)}/content`, {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: controller.signal,
      });
      if (!res.ok) throw Object.assign(new Error(`Falha ao baixar o vídeo gerado (HTTP ${res.status}).`), { retryable: res.status >= 500 });
      const bytes = Buffer.from(await res.arrayBuffer());
      const mime = res.headers.get('content-type') || 'video/mp4';
      return { status: 'completed', progress: 100, bytes, mime };
    }
    if (status === 'failed') {
      return { status: 'failed', error: json.error?.message || 'O provedor informou falha na geração.' };
    }
    const progress = typeof json.progress === 'number' ? Math.max(0, Math.min(100, json.progress)) : null;
    return { status: 'processing', progress };
  },
};

// ---------------- Adaptador fal.ai Queue ----------------
// API oficial: POST https://queue.fal.run/{endpoint}, status_url / response_url retornados pelo provedor.
const falAdapter = {
  kind: 'fal_queue',
  async submit(ctx) {
    const key = process.env.FAL_KEY;
    if (!key) throw new Error('FAL_KEY não configurada.');
    const mapping = ctx.mapping || {};
    const endpoint =
      ctx.mode === 'image_to_video'
        ? mapping.image_endpoint || mapping.endpoint
        : ctx.mode === 'video_to_video'
          ? mapping.video_endpoint || mapping.endpoint
          : mapping.endpoint;
    if (!endpoint) throw new Error('Modelo sem endpoint configurado no AI MODEL MANAGER.');
    if (ctx.mode === 'video_to_video' && !mapping.video_endpoint) {
      throw new Error('O modelo selecionado não suporta transformação de vídeo (vídeo para vídeo).');
    }
    const vars = {
      prompt: ctx.prompt,
      duration: ctx.durationSec,
      durationString: String(ctx.durationSec),
      aspectRatio: ctx.aspectRatio,
      resolution: ctx.resolution,
      imageUrl: ctx.imageUrl,
      videoUrl: ctx.videoUrl,
    };
    const input = {};
    for (const [k, tpl] of Object.entries(mapping.input || {})) {
      if (typeof tpl === 'string' && tpl.startsWith('$')) {
        const value = vars[tpl.slice(1)];
        if (value !== undefined && value !== null && value !== '') input[k] = value;
      } else {
        input[k] = tpl;
      }
    }
    const json = await fetchJson(`https://queue.fal.run/${endpoint}`, {
      method: 'POST',
      headers: { Authorization: `Key ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    return {
      providerJobId: json.request_id,
      statusUrl: json.status_url,
      responseUrl: json.response_url,
      raw: json,
    };
  },
  async poll(ctx) {
    const key = process.env.FAL_KEY;
    const statusUrl = ctx.providerStatusUrl || `https://queue.fal.run/requests/${encodeURIComponent(ctx.providerJobId)}/status`;
    const json = await fetchJson(statusUrl, { headers: { Authorization: `Key ${key}` } });
    const status = String(json.status || '');
    if (status === 'COMPLETED') {
      const responseUrl = ctx.providerResponseUrl;
      if (!responseUrl) throw new Error('Provedor não retornou a URL do resultado.');
      const result = await fetchJson(responseUrl, { headers: { Authorization: `Key ${key}` } });
      const path = String(ctx.mapping?.videoPath || 'video.url').split('.');
      let node = result;
      for (const part of path) node = node ? node[part] : null;
      if (!node || typeof node !== 'string') throw new Error('Resposta do provedor sem URL de vídeo.');
      const res = await fetch(node);
      if (!res.ok) throw Object.assign(new Error(`Falha ao baixar o vídeo do provedor (HTTP ${res.status}).`), { retryable: res.status >= 500 });
      const bytes = Buffer.from(await res.arrayBuffer());
      return { status: 'completed', progress: 100, bytes, mime: res.headers.get('content-type') || 'video/mp4' };
    }
    if (status === 'FAILED' || status === 'ERROR') {
      return { status: 'failed', error: json.error || 'O provedor informou falha na geração.' };
    }
    return { status: 'processing', progress: null };
  },
};

// ---------------- Adaptador exclusivo de testes automatizados ----------------
// Só existe quando VISIONAI_TEST_PROVIDER=1 (nunca em produção). Permite validar o ciclo
// completo de tarefa (submissão, polling, download, cobrança/estorno) sem provedor externo.
const testAdapter = {
  kind: 'test_provider',
  async submit(ctx) {
    if (process.env.VISIONAI_TEST_PROVIDER !== '1') throw new Error('Adaptador de teste desativado.');
    return { providerJobId: `test_${uid()}` };
  },
  async poll(ctx) {
    if (process.env.VISIONAI_TEST_PROVIDER !== '1') throw new Error('Adaptador de teste desativado.');
    const polls = (ctx.polls || 0) + 1;
    if (String(ctx.params?.simulate || '') === 'fail' || process.env.VISIONAI_TEST_PROVIDER_FAIL === '1') {
      return { status: 'failed', error: 'Falha simulada pelo provedor de teste.' };
    }
    if (polls < 1) return { status: 'processing', progress: 50 };
    const file = process.env.VISIONAI_TEST_PROVIDER_FILE;
    if (!file) throw new Error('VISIONAI_TEST_PROVIDER_FILE não definido.');
    const fs = await import('node:fs');
    const bytes = fs.readFileSync(file);
    return { status: 'completed', progress: 100, bytes, mime: file.endsWith('.webm') ? 'video/webm' : 'video/mp4' };
  },
};

const ADAPTERS = { openai_video: openaiAdapter, fal_queue: falAdapter, test_provider: testAdapter };

export function adapterFor(kind) {
  return ADAPTERS[kind] || null;
}

// ---------------- Consultas ao catálogo de provedores e modelos ----------------
export function providerRuntimeStatus(provider) {
  if (!provider) return 'inactive';
  if (provider.status === 'disabled') return 'disabled';
  const required = String(provider.required_env || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (required.length && !required.some((k) => !!process.env[k])) return 'unconfigured';
  return 'active';
}

export function listProviders() {
  return all('SELECT * FROM ai_providers ORDER BY name').map((p) => ({
    id: p.id,
    name: p.name,
    kind: p.kind,
    status: providerRuntimeStatus(p),
    storedStatus: p.status,
    capabilities: parseJson(p.capabilities_json, []),
    requiredEnv: p.required_env,
    docsUrl: p.docs_url,
    configured: providerRuntimeStatus(p) === 'active',
  }));
}

export function listModels() {
  const providers = Object.fromEntries(listProviders().map((p) => [p.id, p]));
  return all('SELECT * FROM ai_models ORDER BY provider_id, name').map((m) => {
    const provider = providers[m.provider_id];
    return {
      id: m.id,
      providerId: m.provider_id,
      providerName: provider?.name || m.provider_id,
      providerStatus: provider?.status || 'unconfigured',
      name: m.name,
      modalities: parseJson(m.modalities_json, []),
      resolutions: parseJson(m.resolutions_json, []),
      durations: parseJson(m.durations_json, []),
      maxDurationSec: m.max_duration_sec,
      supportsReferenceImages: !!m.supports_reference_images,
      supportsVideoInput: !!m.supports_video_input,
      supportsAudio: !!m.supports_audio,
      estimatedCostUsd5s: m.estimated_cost_usd_5s,
      qualityTier: m.quality_tier,
      status: m.status,
      available: provider?.configured === true && m.status === 'active' && !!adapterFor(provider?.kind),
      requiredEnv: provider?.requiredEnv || null,
    };
  });
}

export function availableModelsFor(mode) {
  return listModels().filter((m) => m.available && m.modalities.includes(mode));
}

export function getModelWithProvider(modelId) {
  const m = get('SELECT * FROM ai_models WHERE id = ?', [modelId]);
  if (!m) return null;
  const p = get('SELECT * FROM ai_providers WHERE id = ?', [m.provider_id]);
  return {
    model: {
      ...m,
      modalities: parseJson(m.modalities_json, []),
      resolutions: parseJson(m.resolutions_json, []),
      durations: parseJson(m.durations_json, []),
      mapping: parseJson(m.mapping_json, {}),
    },
    provider: p ? { ...p, status: providerRuntimeStatus(p) } : null,
  };
}

export function requeueModel(modelId) {
  return get('SELECT * FROM ai_models WHERE id = ?', [modelId]);
}

export function upsertProvider({ id, name, kind, status, capabilities, requiredEnv, docsUrl }) {
  const existing = get('SELECT * FROM ai_providers WHERE id = ?', [id]);
  const ts = nowIso();
  if (existing) {
    run(
      `UPDATE ai_providers SET name = ?, kind = ?, status = ?, capabilities_json = ?, required_env = ?, docs_url = ?, updated_at = ? WHERE id = ?`,
      [name || existing.name, kind || existing.kind, status || existing.status, JSON.stringify(capabilities || parseJson(existing.capabilities_json, [])), requiredEnv ?? existing.required_env, docsUrl ?? existing.docs_url, ts, id],
    );
  } else {
    run(
      `INSERT INTO ai_providers (id, name, kind, status, capabilities_json, required_env, docs_url, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`,
      [id, name || id, kind || 'fal_queue', status || 'active', JSON.stringify(capabilities || []), requiredEnv || null, docsUrl || null, ts, ts],
    );
  }
  return get('SELECT * FROM ai_providers WHERE id = ?', [id]);
}

export function upsertModel(input) {
  const existing = get('SELECT * FROM ai_models WHERE id = ?', [input.id]);
  const ts = nowIso();
  if (existing) {
    run(
      `UPDATE ai_models SET provider_id = ?, name = ?, modalities_json = ?, resolutions_json = ?, durations_json = ?, max_duration_sec = ?,
         supports_reference_images = ?, supports_video_input = ?, supports_audio = ?, estimated_cost_usd_5s = ?, quality_tier = ?, status = ?, mapping_json = ?, updated_at = ?
       WHERE id = ?`,
      [
        input.providerId ?? existing.provider_id,
        input.name ?? existing.name,
        JSON.stringify(input.modalities ?? parseJson(existing.modalities_json, [])),
        JSON.stringify(input.resolutions ?? parseJson(existing.resolutions_json, [])),
        JSON.stringify(input.durations ?? parseJson(existing.durations_json, [])),
        input.maxDurationSec ?? existing.max_duration_sec,
        input.supportsReferenceImages ?? existing.supports_reference_images,
        input.supportsVideoInput ?? existing.supports_video_input,
        input.supportsAudio ?? existing.supports_audio,
        input.estimatedCostUsd5s ?? existing.estimated_cost_usd_5s,
        input.qualityTier ?? existing.quality_tier,
        input.status ?? existing.status,
        JSON.stringify(input.mapping ?? parseJson(existing.mapping_json, {})),
        ts,
        input.id,
      ],
    );
  } else {
    run(
      `INSERT INTO ai_models (id, provider_id, name, modalities_json, resolutions_json, durations_json, max_duration_sec, supports_reference_images,
         supports_video_input, supports_audio, estimated_cost_usd_5s, quality_tier, status, mapping_json, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        input.id, input.providerId, input.name || input.id, JSON.stringify(input.modalities || ['text_to_video']),
        JSON.stringify(input.resolutions || ['720p']), JSON.stringify(input.durations || [5]), input.maxDurationSec || 5,
        input.supportsReferenceImages ? 1 : 0, input.supportsVideoInput ? 1 : 0, input.supportsAudio ? 1 : 0,
        input.estimatedCostUsd5s ?? null, input.qualityTier || null, input.status || 'active', JSON.stringify(input.mapping || {}), ts, ts,
      ],
    );
  }
  return get('SELECT * FROM ai_models WHERE id = ?', [input.id]);
}

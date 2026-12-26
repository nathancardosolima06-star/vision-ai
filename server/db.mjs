// Camada de banco de dados da VisionAI (SQLite via sql.js, persistido em arquivo).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import initSqlJs from 'sql.js';
import { STYLES } from './styles-data.mjs';

export const STORAGE_DIR = process.env.VISIONAI_STORAGE_DIR || path.join(process.cwd(), 'storage');
export const DB_FILE = process.env.VISIONAI_DB_FILE || path.join(STORAGE_DIR, 'visionai.sqlite');
fs.mkdirSync(STORAGE_DIR, { recursive: true });
fs.mkdirSync(path.join(STORAGE_DIR, 'uploads'), { recursive: true });

export const uid = (prefix = '') => prefix + crypto.randomBytes(10).toString('hex');
export const nowIso = () => new Date().toISOString();

let db = null;
let dirty = false;
let flushTimer = null;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL,
  avatar_url TEXT,
  role TEXT NOT NULL DEFAULT 'user',
  plan_id TEXT NOT NULL DEFAULT 'free',
  trial_ends_at TEXT,
  locale TEXT NOT NULL DEFAULT 'pt-BR',
  timezone TEXT NOT NULL DEFAULT 'America/Sao_Paulo',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_settings (
  user_id TEXT PRIMARY KEY,
  theme TEXT NOT NULL DEFAULT 'dark',
  language TEXT NOT NULL DEFAULT 'pt-BR',
  notify_generation INTEGER NOT NULL DEFAULT 1,
  notify_billing INTEGER NOT NULL DEFAULT 1,
  notify_news INTEGER NOT NULL DEFAULT 0,
  default_model_id TEXT,
  default_resolution TEXT,
  default_style_id TEXT,
  privacy_share_analytics INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS credit_wallets (
  user_id TEXT PRIMARY KEY,
  daily_balance INTEGER NOT NULL DEFAULT 0,
  daily_last_renewal TEXT,
  monthly_balance INTEGER NOT NULL DEFAULT 0,
  monthly_expires_at TEXT,
  reserved INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS credit_transactions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL,
  bucket TEXT NOT NULL,
  amount INTEGER NOT NULL,
  job_id TEXT,
  reference TEXT,
  balance_daily_after INTEGER,
  balance_monthly_after INTEGER,
  description TEXT,
  meta_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tx_user ON credit_transactions(user_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS ux_tx_job_type ON credit_transactions(job_id, type) WHERE job_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_tx_type_ref ON credit_transactions(type, reference) WHERE reference IS NOT NULL;

CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  status TEXT NOT NULL,
  gateway TEXT,
  gateway_subscription_id TEXT,
  current_period_start TEXT,
  current_period_end TEXT,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sub_user ON subscriptions(user_id, status);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  gateway TEXT NOT NULL,
  gateway_payment_id TEXT,
  amount REAL NOT NULL,
  currency TEXT NOT NULL DEFAULT 'BRL',
  status TEXT NOT NULL,
  method TEXT,
  external_reference TEXT,
  qr_code TEXT,
  qr_code_base64 TEXT,
  payload_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  paid_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_payment_gateway ON payments(gateway, gateway_payment_id) WHERE gateway_payment_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS webhook_events (
  id TEXT PRIMARY KEY,
  gateway TEXT NOT NULL,
  topic TEXT,
  received_at TEXT NOT NULL,
  payload_json TEXT,
  processed INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS ai_providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'unconfigured',
  capabilities_json TEXT,
  required_env TEXT,
  docs_url TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_models (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL,
  name TEXT NOT NULL,
  modalities_json TEXT NOT NULL,
  resolutions_json TEXT NOT NULL,
  durations_json TEXT NOT NULL,
  max_duration_sec INTEGER NOT NULL,
  supports_reference_images INTEGER NOT NULL DEFAULT 0,
  supports_video_input INTEGER NOT NULL DEFAULT 0,
  supports_audio INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd_5s REAL,
  credits_reference_per_5s REAL,
  quality_tier TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  mapping_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_models_provider ON ai_models(provider_id);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  kind TEXT NOT NULL DEFAULT 'generation',
  folder TEXT,
  style_id TEXT,
  model_id TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  cover_asset_id TEXT,
  data_json TEXT,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_projects_user ON projects(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS generations (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  user_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  prompt TEXT,
  style_id TEXT,
  character_ids_json TEXT,
  params_json TEXT,
  resolution TEXT,
  duration_sec INTEGER,
  model_id TEXT,
  provider_id TEXT,
  cost_credits INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'waiting',
  result_asset_id TEXT,
  error_message TEXT,
  request_key TEXT,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_gen_request ON generations(user_id, request_key) WHERE request_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_gen_user ON generations(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS generation_jobs (
  id TEXT PRIMARY KEY,
  generation_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  provider_id TEXT,
  model_id TEXT,
  status TEXT NOT NULL DEFAULT 'waiting',
  progress REAL,
  provider_job_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  reservation_state TEXT NOT NULL DEFAULT 'none',
  error_message TEXT,
  created_at TEXT NOT NULL,
  submitted_at TEXT,
  next_poll_at TEXT,
  updated_at TEXT NOT NULL,
  remote_id TEXT,
  remote_status TEXT,
  remote_url_json TEXT,
  submit_response_json TEXT,
  remote_result_json TEXT,
  last_error TEXT,
  poll_started_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON generation_jobs(status, next_poll_at);

CREATE TABLE IF NOT EXISTS characters (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  appearance TEXT,
  clothing TEXT,
  visual_traits TEXT,
  dominant_colors TEXT,
  continuity_notes TEXT,
  asset_ids_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_characters_user ON characters(user_id);

CREATE TABLE IF NOT EXISTS uploaded_assets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  original_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  duration_sec REAL,
  storage_path TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_assets_user ON uploaded_assets(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS style_presets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT,
  prompt_hint TEXT NOT NULL,
  palette_json TEXT,
  motif TEXT,
  is_home INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 100,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS folder_paths (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_folders_user ON folder_paths(user_id);

CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_logs (
  id TEXT PRIMARY KEY,
  actor_id TEXT,
  action TEXT NOT NULL,
  target_id TEXT,
  details_json TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS demo_showcase (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  style_id TEXT,
  prompt TEXT NOT NULL,
  duration_sec INTEGER,
  resolution TEXT,
  sort INTEGER NOT NULL DEFAULT 100
);
`;

function normalizeParams(params) {
  return (params || []).map((p) => {
    if (p === undefined) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    if (p !== null && typeof p === 'object' && !(p instanceof Uint8Array)) return JSON.stringify(p);
    return p;
  });
}

export async function initDb() {
  const SQL = await initSqlJs();
  let existing = null;
  if (fs.existsSync(DB_FILE)) {
    try {
      existing = fs.readFileSync(DB_FILE);
    } catch {
      existing = null;
    }
  }
  db = existing ? new SQL.Database(new Uint8Array(existing)) : new SQL.Database();
  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec(SCHEMA);
  seedBaseData();
  persist(true);
  return db;
}

export function all(sql, params = []) {
  const stmt = db.prepare(sql);
  const rows = [];
  try {
    stmt.bind(normalizeParams(params));
    while (stmt.step()) rows.push(stmt.getAsObject());
  } finally {
    stmt.free();
  }
  return rows;
}

export function get(sql, params = []) {
  const rows = all(sql, params);
  return rows.length ? rows[0] : null;
}

export function run(sql, params = []) {
  db.run(sql, normalizeParams(params));
  const changes = db.getRowsModified();
  markDirty();
  return { changes };
}

let txDepth = 0;

export function tx(fn) {
  // Transações aninhadas participam da transação externa: o COMMIT/ROLLBACK só
  // acontece no nível mais externo, preservando a atomicidade (ex.: criar
  // projeto + reservar créditos precisam falhar juntos).
  if (txDepth > 0) {
    txDepth += 1;
    try {
      return fn();
    } finally {
      txDepth -= 1;
    }
  }
  db.run('BEGIN');
  txDepth = 1;
  try {
    const result = fn();
    db.run('COMMIT');
    txDepth = 0;
    markDirty();
    return result;
  } catch (err) {
    txDepth = 0;
    try {
      db.run('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  }
}

function markDirty() {
  dirty = true;
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    persist();
  }, 120);
  if (typeof flushTimer.unref === 'function') flushTimer.unref();
}

export function persist(force = false) {
  if (!dirty && !force) return;
  dirty = false;
  const data = db.export();
  const tmp = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmp, Buffer.from(data));
  fs.renameSync(tmp, DB_FILE);
}

function seedBaseData() {
  const ts = nowIso();
  // Estilos
  for (const s of STYLES) {
    const exists = get('SELECT id FROM style_presets WHERE id = ?', [s.id]);
    if (!exists) {
      run(
        `INSERT INTO style_presets (id, name, category, description, prompt_hint, palette_json, motif, is_home, sort, active, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,1,?,?)`,
        [s.id, s.name, s.category, s.description, s.promptHint, s.palette, s.motif, s.home ? 1 : 0, s.sort, ts, ts],
      );
    }
  }
  // Provedores (status é calculado em runtime a partir das variáveis de ambiente)
  const providers = [
    {
      id: 'openai',
      name: 'OpenAI Videos (Sora)',
      kind: 'openai_video',
      required_env: 'OPENAI_API_KEY',
      docs_url: 'https://platform.openai.com/docs/guides/video-generation',
      capabilities: ['text_to_video', 'image_to_video', 'reference_image'],
    },
    {
      id: 'fal',
      name: 'fal.ai (Veo, Kling e outros modelos de vídeo)',
      kind: 'fal_queue',
      required_env: 'FAL_KEY',
      docs_url: 'https://docs.fal.ai/model-apis/model-endpoints/queue',
      capabilities: ['text_to_video', 'image_to_video', 'video_to_video', 'reference_image'],
    },
  ];
  for (const p of providers) {
    if (!get('SELECT id FROM ai_providers WHERE id = ?', [p.id])) {
      run(
        `INSERT INTO ai_providers (id, name, kind, status, capabilities_json, required_env, docs_url, created_at, updated_at)
         VALUES (?,?,?,'unconfigured',?,?,?,?,?)`,
        [p.id, p.name, p.kind, p.capabilities, p.required_env, p.docs_url, ts, ts],
      );
    }
  }
  const models = [
    {
      id: 'openai:sora-2',
      provider_id: 'openai',
      name: 'Sora 2',
      modalities: ['text_to_video', 'image_to_video'],
      resolutions: ['720p'],
      durations: [4, 8, 12],
      max_duration_sec: 12,
      ref: 1,
      video: 0,
      audio: 0,
      cost: 0.4,
      quality: 'alta',
      mapping: { model: 'sora-2', sizes: { '720p': { '16:9': '1280x720', '9:16': '720x1280' } } },
    },
    {
      id: 'openai:sora-2-pro',
      provider_id: 'openai',
      name: 'Sora 2 Pro',
      modalities: ['text_to_video', 'image_to_video'],
      resolutions: ['720p', '1080p'],
      durations: [4, 8, 12],
      max_duration_sec: 12,
      ref: 1,
      video: 0,
      audio: 0,
      cost: 0.9,
      quality: 'máxima',
      mapping: {
        model: 'sora-2-pro',
        sizes: {
          '720p': { '16:9': '1280x720', '9:16': '720x1280' },
          '1080p': { '16:9': '1792x1024', '9:16': '1024x1792' },
        },
      },
    },
    {
      id: 'fal:veo3.1',
      provider_id: 'fal',
      name: 'Google Veo 3.1 (via fal.ai)',
      modalities: ['text_to_video', 'image_to_video'],
      resolutions: ['720p', '1080p'],
      durations: [4, 6, 8],
      max_duration_sec: 8,
      ref: 1,
      video: 0,
      audio: 1,
      cost: 1.2,
      quality: 'máxima',
      mapping: {
        endpoint: 'fal-ai/veo3.1',
        image_endpoint: 'fal-ai/veo3.1/image-to-video',
        input: { prompt: '$prompt', aspect_ratio: '$aspectRatio', duration: '$duration', resolution: '$resolution', image_url: '$imageUrl' },
        videoPath: 'video.url',
      },
    },
    {
      id: 'fal:kling-v2',
      provider_id: 'fal',
      name: 'Kling 2.x (via fal.ai)',
      modalities: ['text_to_video', 'image_to_video', 'video_to_video'],
      resolutions: ['720p', '1080p'],
      durations: [5, 10],
      max_duration_sec: 10,
      ref: 1,
      video: 1,
      audio: 0,
      cost: 1.5,
      quality: 'alta',
      mapping: {
        endpoint: 'fal-ai/kling-video/v2/master/text-to-video',
        image_endpoint: 'fal-ai/kling-video/v2/master/image-to-video',
        video_endpoint: 'fal-ai/kling-video/v2/master/video-to-video',
        input: { prompt: '$prompt', duration: '$durationString', aspect_ratio: '$aspectRatio', image_url: '$imageUrl', video_url: '$videoUrl' },
        videoPath: 'video.url',
      },
    },
  ];
  for (const m of models) {
    if (!get('SELECT id FROM ai_models WHERE id = ?', [m.id])) {
      run(
        `INSERT INTO ai_models (id, provider_id, name, modalities_json, resolutions_json, durations_json, max_duration_sec,
           supports_reference_images, supports_video_input, supports_audio, estimated_cost_usd_5s, quality_tier, status, mapping_json, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'active',?,?,?)`,
        [
          m.id, m.provider_id, m.name, m.modalities, m.resolutions, m.durations, m.max_duration_sec,
          m.ref, m.video, m.audio, m.cost, m.quality, m.mapping, ts, ts,
        ],
      );
    }
  }
  // Provedor exclusivo da suíte automatizada. Só existe com VISIONAI_TEST_PROVIDER=1,
  // nunca em produção, e nunca é apresentado como geração real ao usuário final.
  if (process.env.VISIONAI_TEST_PROVIDER === '1') {
    if (!get('SELECT id FROM ai_providers WHERE id = ?', ['test'])) {
      run(
        `INSERT INTO ai_providers (id, name, kind, status, capabilities_json, required_env, docs_url, created_at, updated_at)
         VALUES (?,?,?,'unconfigured',?,?,?,?,?)`,
        ['test', 'Provedor de testes automatizados', 'test_provider',
          'text_to_video,image_to_video,video_to_video,reference_image', 'VISIONAI_TEST_PROVIDER', null, ts, ts],
      );
    }
    if (!get('SELECT id FROM ai_models WHERE id = ?', ['test:video'])) {
      run(
        `INSERT INTO ai_models (id, provider_id, name, modalities_json, resolutions_json, durations_json, max_duration_sec,
           supports_reference_images, supports_video_input, supports_audio, estimated_cost_usd_5s, quality_tier, status, mapping_json, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'active',?,?,?)`,
        ['test:video', 'test', 'Modelo de teste (suíte automatizada)', ['text_to_video', 'image_to_video', 'video_to_video'],
          ['720p', '1080p', '2k', '4k'], [5, 10, 30, 60, 120], 120, 1, 1, 0, 0, 'standard', {}, ts, ts],
      );
    }
  }
  // Galeria demonstrativa (claramente identificada como demonstração, sem vídeo real)
  const showcase = [
    { id: 'demo-1', title: 'Corrida neon em cidade futurista', style: 'cyberpunk', resolution: '1080p', duration: 12,
      prompt: 'Um carro esportivo atravessando uma cidade futurista durante a noite, com iluminação cinematográfica, reflexos nas ruas molhadas e câmera acompanhando o veículo.' },
    { id: 'demo-2', title: 'Guardião do vale de cristais', style: 'animacao-3d-estilizada', resolution: '1080p', duration: 12,
      prompt: 'Um pequeno guardião de pedra caminha por um vale de cristais brilhantes ao amanhecer, com luz volumétrica suave e câmera em travelling lateral lento.' },
    { id: 'demo-3', title: 'Travessia no deserto de dunas', style: 'ultra-realista', resolution: '1080p', duration: 12,
      prompt: 'Uma caravana de exploradores atravessa dunas douradas no fim da tarde, poeira iluminada pelo sol baixo, câmera aérea acompanhando o grupo.' },
    { id: 'demo-4', title: 'Floresta dos sussurros', style: 'fantasia', resolution: '1080p', duration: 12,
      prompt: 'Uma floresta encantada com partículas luminosas flutuando entre árvores gigantes, câmera orbital lenta ao redor de uma clareira iluminada.' },
  ];
  for (const d of showcase) {
    if (!get('SELECT id FROM demo_showcase WHERE id = ?', [d.id])) {
      run(
        `INSERT INTO demo_showcase (id, title, style_id, prompt, duration_sec, resolution, sort) VALUES (?,?,?,?,?,?,?)`,
        [d.id, d.title, d.style, d.prompt, d.duration, d.resolution, 100],
      );
    }
  }
}

export function countTable(table) {
  const row = get(`SELECT COUNT(*) AS c FROM ${table}`);
  return row ? row.c : 0;
}

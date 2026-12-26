// VISIONAI — servidor HTTP (API + frontend estático).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import { initDb, get, all, run, persist, uid, nowIso, STORAGE_DIR } from './db.mjs';
import {
  PLANS, PLAN_ORDER, getPlan, publicPlans, formatBrl, effectiveLimits, resolutionRank, RESOLUTION_ORDER,
  SPECIAL_LIMITS, MAX_UPLOAD_BYTES, creditsForDuration,
} from './plans.mjs';
import {
  hashPassword, verifyPassword, signToken, publicUser, isSpecialAccount, isAdminAccount,
  requireAuth, requireAdmin, rateLimit, logAdminAction, loadUserByEmail, loadUserById,
} from './auth.mjs';
import {
  walletSummary, listTransactions, adminAdjustCredits, ensureWallet, syncWallet, resolvePlanState,
} from './credits.mjs';
import {
  CAMERA_MOVEMENTS, CAMERA_ANGLES, LIGHTING, SPEEDS, ASPECT_RATIOS, MODES, MODE_LABELS, screenPrompt,
} from './catalog.mjs';
import {
  receiveUpload, saveAssetRow, probeDuration, assetFilePath, verifyAssetToken, publicAssetUrl, publicBaseUrl, UPLOAD_DIR,
} from './media.mjs';
import { listProviders, listModels, upsertProvider, upsertModel, availableModelsFor } from './models.mjs';
import {
  HttpError, validatePayload, quoteGeneration, createGeneration, serializeGeneration, tick,
  startWorker, cancelGenerationJob, recoverInterruptedJobs, parseJson,
} from './jobs.mjs';
import {
  billingStatus, createPixPayment, createSubscriptionCheckout, cancelUserSubscription,
  handleMercadoPagoWebhook, listUserPayments,
} from './billing.mjs';
import { editorCapabilities, renderTimeline } from './editor.mjs';
import { STYLES } from './styles-data.mjs';

const PORT = Number(process.env.PORT) || 3000;
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '2mb', verify: (req, res, buf) => { req.rawBody = buf; } }));

// Carrega .env local quando existir (sem dependência externa; em produção use as variáveis do ambiente).
try { if (typeof process.loadEnvFile === 'function' && fs.existsSync('.env')) process.loadEnvFile('.env'); } catch { /* opcional */ }

// ---------- Helpers ----------
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/** Usuário público com URL assinada atualizada para a foto de perfil (avatar_url guarda "asset:<id>"). */
function viewUser(req, user) {
  const out = publicUser(user);
  if (!out) return out;
  if (user && typeof user.avatar_url === 'string' && user.avatar_url.startsWith('asset:')) {
    const aid = user.avatar_url.slice(6);
    const a = get('SELECT id FROM uploaded_assets WHERE id = ? AND user_id = ?', [aid, user.id]);
    out.avatarUrl = a ? publicAssetUrl(req, aid, user.id, '30d') : null;
  }
  return out;
}
const str = (v, max = 200) => (v === undefined || v === null ? '' : String(v).trim()).slice(0, max);

function demoMode() {
  return availableModelsFor('text_to_video').length === 0;
}

function parseJsonSafe(v, f) {
  try { return v ? JSON.parse(v) : f; } catch { return f; }
}

function settingsFor(userId) {
  let s = get('SELECT * FROM user_settings WHERE user_id = ?', [userId]);
  if (!s) {
    run('INSERT INTO user_settings (user_id, updated_at) VALUES (?, ?)', [userId, nowIso()]);
    s = get('SELECT * FROM user_settings WHERE user_id = ?', [userId]);
  }
  return s;
}

function serializeAsset(a, req, userId) {
  return {
    id: a.id,
    kind: a.kind,
    originalName: a.original_name,
    mime: a.mime,
    sizeBytes: a.size_bytes,
    durationSec: a.duration_sec,
    createdAt: a.created_at,
    url: publicAssetUrl(req, a.id, userId, '6h'),
  };
}

/** Geração serializada com URLs de resultado/thumbnail assinadas e vinculadas ao dono. */
function genView(req, g, detailed = false, ownerId = null) {
  const out = serializeGeneration(g, req, detailed);
  const uidOwner = ownerId || g.user_id;
  if (g.result_asset_id) out.resultUrl = publicAssetUrl(req, g.result_asset_id, uidOwner, '6h');
  if (g.thumbnail_asset_id) out.thumbnailUrl = publicAssetUrl(req, g.thumbnail_asset_id, uidOwner, '6h');
  if (!g.thumbnail_asset_id && g.style_id) out.thumbnailUrl = `/api/styles/${encodeURIComponent(g.style_id)}/art.svg`;
  return out;
}

// ---------- Health / config / catálogo público ----------
app.get('/api/health', (req, res) => {
  res.json({ ok: true, service: 'visionai', time: nowIso() });
});

app.get('/api/config', (req, res) => {
  const providers = listProviders();
  res.json({
    brand: { name: 'VISIONAI', slogan: 'Sua imaginação. Nosso universo.', currency: 'BRL', timezone: 'America/Sao_Paulo' },
    demoMode: demoMode(),
    generation: {
      available: providers.some((p) => p.status === 'active' && (p.kind === 'openai_video' || p.kind === 'fal_queue')),
      providers: providers.map((p) => ({ id: p.id, name: p.name, status: p.status, configured: p.configured, requiredEnv: p.requiredEnv && p.requiredEnv.split(',').map((s) => s.trim()) })),
    },
    billing: billingStatus(),
    editor: editorCapabilities(),
    audio: { ttsAvailable: !!process.env.OPENAI_API_KEY, provider: 'OpenAI TTS', requiredEnv: ['OPENAI_API_KEY'] },
    limits: { maxUploadBytes: MAX_UPLOAD_BYTES, uploadExtensions: { image: ['png', 'jpg', 'jpeg', 'webp'], video: ['mp4', 'webm', 'mov'], audio: ['mp3', 'wav', 'ogg'] } },
  });
});

app.get('/api/plans', (req, res) => {
  res.json({ plans: publicPlans(), currency: 'BRL' });
});

app.get('/api/catalog', (req, res) => {
  res.json({
    cameraMovements: CAMERA_MOVEMENTS,
    cameraAngles: CAMERA_ANGLES,
    lighting: LIGHTING,
    speeds: SPEEDS,
    aspectRatios: ASPECT_RATIOS,
    residues: [],
    modes: MODES.map((m) => ({ id: m, label: MODE_LABELS[m] })),
    resolutions: RESOLUTION_ORDER,
    qualities: [{ id: 'standard', label: 'Padrão' }, { id: 'high', label: 'Alta' }, { id: 'premium', label: 'Premium' }],
  });
});

app.get('/api/models', (req, res) => {
  res.json({ models: listModels(), demoMode: demoMode() });
});

app.get('/api/styles', (req, res) => {
  const rows = all('SELECT * FROM style_presets WHERE active = 1 ORDER BY category, sort, name');
  const styles = rows.map((s) => ({
    id: s.id, name: s.name, category: s.category, description: s.description, promptHint: s.prompt_hint,
    palette: parseJsonSafe(s.palette_json, []), motif: s.motif, isHome: !!s.is_home, sort: s.sort, imageUrl: `/api/styles/${encodeURIComponent(s.id)}/art.svg`,
  }));
  res.json({ styles, categories: [...new Set(styles.map((s) => s.category))] });
});

// Arte ilustrativa determinística de cada estilo (SVG local, sem dependência externa).
app.get('/api/styles/:id/art.svg', (req, res) => {
  const s = get('SELECT * FROM style_presets WHERE id = ?', [req.params.id]);
  if (!s) return res.status(404).send('Estilo não encontrado');
  const pal = parseJsonSafe(s.palette_json, ['#8257FF', '#477BFF', '#11131D', '#FFFFFF']);
  const [c1, c2, c3, c4] = [pal[0] || '#8257FF', pal[1] || '#477BFF', pal[2] || '#11131D', pal[3] || '#FFFFFF'];
  const seed = crypto.createHash('md5').update(s.id).digest('hex').slice(0, 8);
  const n = parseInt(seed, 16);
  const rnd = (i) => ((n >> (i % 24)) & 255) / 255;
  const shapes = Array.from({ length: 7 }, (_, i) => {
    const x = Math.round(50 + rnd(i * 3) * 300);
    const y = Math.round(40 + rnd(i * 3 + 1) * 160);
    const r = Math.round(18 + rnd(i * 3 + 2) * 55);
    const op = (0.14 + rnd(i + 5) * 0.3).toFixed(2);
    return `<circle cx="${x}" cy="${y}" r="${r}" fill="${i % 2 ? c1 : c2}" opacity="${op}"/>`;
  }).join('');
  const motifY = Math.round(80 + rnd(7) * 80);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 240" width="400" height="240">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c3}"/><stop offset="0.55" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient>
<radialGradient id="r" cx="0.7" cy="0.25" r="0.8"><stop offset="0" stop-color="${c4}" stop-opacity="0.55"/><stop offset="1" stop-color="${c4}" stop-opacity="0"/></radialGradient></defs>
<rect width="400" height="240" fill="url(#g)"/><rect width="400" height="240" fill="url(#r)"/>${shapes}
<path d="M0 ${motifY + 90} C 70 ${motifY + 20}, 130 ${motifY + 150}, 210 ${motifY + 70} S 340 ${motifY + 150}, 400 ${motifY + 40} V240 H0 Z" fill="${c3}" opacity="0.55"/>
<text x="20" y="220" font-family="Inter,system-ui,sans-serif" font-size="17" font-weight="700" fill="${c4}" opacity="0.9">${String(s.name).replace(/&/g, '&amp;').replace(/</g, '&lt;')}</text></svg>`;
  res.setHeader('Content-Type', 'image/svg+xml');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.send(svg);
});

app.get('/api/demo', (req, res) => {
  const rows = all('SELECT * FROM demo_showcase ORDER BY sort');
  res.json({
    demoMode: demoMode(),
    items: rows.map((r) => ({
      id: r.id, title: r.title, styleId: r.style_id, prompt: r.prompt, durationSec: r.duration_sec,
      resolution: r.resolution, isDemo: true, label: 'Exemplo demonstrativo — não é uma geração real do usuário',
      imageUrl: r.style_id ? `/api/styles/${encodeURIComponent(r.style_id)}/art.svg` : null,
    })),
  });
});

// ---------- Autenticação ----------
app.post('/api/auth/register', rateLimit({ key: 'register', limit: 10, windowMs: 60000 }), wrap(async (req, res) => {
  const email = str(req.body.email, 180).toLowerCase();
  const password = String(req.body.password || '');
  const displayName = str(req.body.displayName, 80) || email.split('@')[0];
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Informe um e-mail válido.');
  if (password.length < 8) throw new HttpError(400, 'A senha deve ter no mínimo 8 caracteres.');
  if (loadUserByEmail(email)) throw new HttpError(409, 'Já existe uma conta com este e-mail.');
  const ts = nowIso();
  const id = uid('usr_');
  const trialEnds = new Date(Date.now() + PLANS.free.trialDays * 86400000).toISOString();
  run(
    `INSERT INTO profiles (id, email, password_hash, display_name, role, plan_id, trial_ends_at, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    [id, email, hashPassword(password), displayName, 'user', 'free', trialEnds, ts, ts],
  );
  settingsFor(id);
  ensureWallet(id);
  const fresh = loadUserById(id);
  res.json({ token: signToken(fresh), user: viewUser(req, fresh), wallet: walletSummary(fresh) });
}));

app.post('/api/auth/login', rateLimit({ key: 'login', limit: 20, windowMs: 60000 }), wrap(async (req, res) => {
  const email = str(req.body.email, 180).toLowerCase();
  const user = loadUserByEmail(email);
  if (!user || !verifyPassword(String(req.body.password || ''), user.password_hash)) {
    throw new HttpError(401, 'E-mail ou senha incorretos.');
  }
  res.json({ token: signToken(user), user: viewUser(req, user), wallet: walletSummary(user) });
}));

app.post('/api/auth/logout', (req, res) => res.json({ ok: true }));

app.get('/api/auth/me', requireAuth, wrap(async (req, res) => {
  const w = walletSummary(req.user);
  res.json({
    user: viewUser(req, req.user),
    wallet: w,
    settings: settingsFor(req.user.id),
    subscription: w.subscription,
  });
}));

app.patch('/api/auth/profile', requireAuth, wrap(async (req, res) => {
  const displayName = str(req.body.displayName, 80);
  if (req.body.displayName !== undefined && !displayName) throw new HttpError(400, 'O nome de exibição não pode ficar vazio.');
  const avatarAssetId = req.body.avatarAssetId ? String(req.body.avatarAssetId) : null;
  if (avatarAssetId) {
    const a = get('SELECT * FROM uploaded_assets WHERE id = ? AND user_id = ? AND kind = ?', [avatarAssetId, req.user.id, 'image']);
    if (!a) throw new HttpError(400, 'Imagem de perfil não encontrada na sua conta.');
  }
  const avatarUrl = req.body.avatarAssetId !== undefined ? (avatarAssetId ? `asset:${avatarAssetId}` : null) : req.user.avatar_url;
  run('UPDATE profiles SET display_name = COALESCE(?, display_name), avatar_url = ?, updated_at = ? WHERE id = ?', [displayName || null, avatarUrl, nowIso(), req.user.id]);
  // Nunca aceitar alterações de papel, plano ou privilégios via perfil.
  res.json({ user: viewUser(req, loadUserById(req.user.id)) });
}));

app.post('/api/auth/forgot-password', rateLimit({ key: 'forgot', limit: 10, windowMs: 60000 }), wrap(async (req, res) => {
  const email = str(req.body.email, 180).toLowerCase();
  const user = loadUserByEmail(email);
  // Resposta idêntica para não revelar existência de contas.
  let token = null;
  if (user) {
    token = crypto.randomBytes(24).toString('hex');
    const hash = crypto.createHash('sha256').update(token).digest('hex');
    run('INSERT INTO password_resets (token_hash, user_id, expires_at, used, created_at) VALUES (?,?,?,0,?)', [hash, user.id, new Date(Date.now() + 30 * 60000).toISOString(), nowIso()]);
  }
  res.json({
    ok: true,
    message: 'Se o e-mail estiver cadastrado, um token de redefinição de 30 minutos foi criado.',
    // Sem serviço de e-mail configurado, o token só é devolvido fora de produção ou quando VISIONAI_EXPOSE_RESET_TOKEN=1.
    emailDelivery: !!process.env.SMTP_URL || !!process.env.RESEND_API_KEY,
    resetToken: process.env.NODE_ENV === 'production' && process.env.VISIONAI_EXPOSE_RESET_TOKEN !== '1' ? null : token,
    note: (!process.env.SMTP_URL && !process.env.RESEND_API_KEY) ? 'Envio de e-mail não configurado: configure SMTP_URL ou RESEND_API_KEY para entrega automática do link.' : undefined,
  });
}));

app.post('/api/auth/reset-password', rateLimit({ key: 'reset', limit: 15, windowMs: 60000 }), wrap(async (req, res) => {
  const token = String(req.body.token || '').trim();
  const password = String(req.body.password || '');
  if (password.length < 8) throw new HttpError(400, 'A nova senha deve ter no mínimo 8 caracteres.');
  if (!token) throw new HttpError(400, 'Token de redefinição ausente.');
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  const row = get('SELECT * FROM password_resets WHERE token_hash = ?', [hash]);
  if (!row || row.used || new Date(row.expires_at).getTime() < Date.now()) throw new HttpError(400, 'Token inválido ou expirado. Solicite novamente.');
  run('UPDATE profiles SET password_hash = ?, updated_at = ? WHERE id = ?', [hashPassword(password), nowIso(), row.user_id]);
  run('UPDATE password_resets SET used = 1 WHERE token_hash = ?', [hash]);
  res.json({ ok: true, message: 'Senha redefinida com sucesso.' });
}));

app.post('/api/auth/delete-account', requireAuth, wrap(async (req, res) => {
  if (String(req.body.confirm || '') !== 'EXCLUIR') throw new HttpError(400, 'Digite EXCLUIR para confirmar a exclusão da conta.');
  const id = req.user.id;
  logAdminAction(null, 'exclusao_propria_conta', id, { email: req.user.email });
  run('DELETE FROM user_settings WHERE user_id = ?', [id]);
  run('DELETE FROM credit_transactions WHERE user_id = ?', [id]);
  run('DELETE FROM credit_wallets WHERE user_id = ?', [id]);
  run('DELETE FROM generation_jobs WHERE user_id = ?', [id]);
  run('DELETE FROM generations WHERE user_id = ?', [id]);
  run('DELETE FROM projects WHERE user_id = ?', [id]);
  run('DELETE FROM characters WHERE user_id = ?', [id]);
  run('DELETE FROM uploaded_assets WHERE user_id = ?', [id]);
  run('DELETE FROM payments WHERE user_id = ?', [id]);
  run('DELETE FROM subscriptions WHERE user_id = ?', [id]);
  run('DELETE FROM profiles WHERE id = ?', [id]);
  res.json({ ok: true, message: 'Conta e dados excluídos.' });
}));

// ---------- Carteira / créditos ----------
app.get('/api/wallet', requireAuth, wrap(async (req, res) => {
  res.json({ wallet: walletSummary(req.user) });
}));

app.get('/api/wallet/transactions', requireAuth, wrap(async (req, res) => {
  res.json({ transactions: listTransactions(req.user.id, 80) });
}));

app.post('/api/generations/quote', requireAuth, wrap(async (req, res) => {
  res.json(quoteGeneration(req.user, req.body || {}));
}));

// ---------- Gerações ----------
app.post('/api/generations', requireAuth, rateLimit({ key: 'gen', limit: 30, windowMs: 60000 }), wrap(async (req, res) => {
  // Triagem de conteúdo: recusa categorias proibidas antes de qualquer cobrança.
  const screen = screenPrompt(`${req.body.prompt || ''} ${req.body.negativePrompt || ''}`);
  if (!screen.ok) throw new HttpError(422, `Conteúdo bloqueado pela política de conteúdo: ${screen.reason}. Revise o texto enviado.`, 'content_policy', { category: screen.reason });
  const out = createGeneration(req.user, req.body || {}, { baseUrl: publicBaseUrl(req) });
  res.status(out.duplicate ? 200 : 201).json({
    generation: genView(req, out.generation, true),
    job: out.job ? { id: out.job.id, status: out.job.status } : null,
    duplicate: out.duplicate,
  });
}));

app.get('/api/generations', requireAuth, wrap(async (req, res) => {
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
  const status = req.query.status ? String(req.query.status) : null;
  const rows = status
    ? all('SELECT * FROM generations WHERE user_id = ? AND status = ? ORDER BY created_at DESC LIMIT ?', [req.user.id, status, limit])
    : all('SELECT * FROM generations WHERE user_id = ? ORDER BY created_at DESC LIMIT ?', [req.user.id, limit]);
  res.json({ generations: rows.map((g) => genView(req, g, false)) });
}));

app.get('/api/generations/:id', requireAuth, wrap(async (req, res) => {
  const g = get('SELECT * FROM generations WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!g) throw new HttpError(404, 'Geração não encontrada.');
  const job = get('SELECT * FROM generation_jobs WHERE generation_id = ?', [g.id]);
  res.json({ generation: genView(req, g, true), job: job ? { id: job.id, status: job.status, progress: job.progress, attempts: job.attempts, error: job.error_message } : null });
}));

app.post('/api/generations/:id/cancel', requireAuth, wrap(async (req, res) => {
  const g = get('SELECT * FROM generations WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!g) throw new HttpError(404, 'Geração não encontrada.');
  const out = cancelGenerationJob(g.id, req.user.id);
  res.json({ generation: genView(req, get('SELECT * FROM generations WHERE id = ?', [g.id]), true), ...out });
}));

app.get('/api/generations/:id/download', requireAuth, wrap(async (req, res) => {
  const g = get('SELECT * FROM generations WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!g || !g.result_asset_id) throw new HttpError(404, 'Resultado indisponível para download.');
  const a = get('SELECT * FROM uploaded_assets WHERE id = ? AND user_id = ?', [g.result_asset_id, req.user.id]);
  if (!a) throw new HttpError(404, 'Arquivo do resultado não encontrado.');
  const file = assetFilePath(a);
  if (!fs.existsSync(file)) throw new HttpError(404, 'Arquivo do resultado ausente no armazenamento.');
  res.download(file, a.original_name);
}));

// ---------- Uploads ----------
app.post('/api/uploads', requireAuth, rateLimit({ key: 'upload', limit: 120, windowMs: 60000 }), wrap(async (req, res) => {
  const limits = effectiveLimits(req.user.plan_id, isSpecialAccount(req.user));
  const up = await receiveUpload(req, res, {});
  try {
    let durationSec = null;
    if (up.kind === 'video' || up.kind === 'audio') {
      durationSec = probeDuration(up.filePath, up.mime);
      if (durationSec === null && up.kind === 'video') {
        throw new HttpError(400, `Não foi possível ler a duração real do vídeo "${up.originalName}". Envie um arquivo MP4/WEBM/MOV válido para validar o limite de duração.`);
      }
      if (durationSec !== null && durationSec > limits.maxUploadDurationSec) {
        const msg = limits.isSpecial
          ? `O arquivo tem ${durationSec.toFixed(1)}s e excede o limite de 20 minutos da conta administrativa especial.`
          : `O arquivo tem ${durationSec.toFixed(1)}s e excede o limite de ${limits.maxUploadDurationSec}s do plano ${limits.planName}.`;
        throw new HttpError(403, msg, 'upload_duration_exceeded', { durationSec, maxDurationSec: limits.maxUploadDurationSec });
      }
    }
    const asset = saveAssetRow({
      assetId: up.assetId, userId: req.user.id, kind: up.kind, originalName: up.originalName,
      mime: up.mime, size: up.size, durationSec, storedName: up.storedName,
    });
    res.status(201).json({ asset: serializeAsset(asset, req, req.user.id) });
  } catch (err) {
    fs.rm(up.filePath, { force: true }, () => {});
    throw err;
  }
}));

app.get('/api/uploads', requireAuth, wrap(async (req, res) => {
  const kind = req.query.kind ? String(req.query.kind) : null;
  const rows = kind && ['image', 'video', 'audio'].includes(kind)
    ? all('SELECT * FROM uploaded_assets WHERE user_id = ? AND kind = ? ORDER BY created_at DESC LIMIT 100', [req.user.id, kind])
    : all('SELECT * FROM uploaded_assets WHERE user_id = ? ORDER BY created_at DESC LIMIT 100', [req.user.id]);
  res.json({ assets: rows.map((a) => serializeAsset(a, req, req.user.id)) });
}));

app.delete('/api/uploads/:id', requireAuth, wrap(async (req, res) => {
  const a = get('SELECT * FROM uploaded_assets WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!a) throw new HttpError(404, 'Arquivo não encontrado.');
  run('DELETE FROM uploaded_assets WHERE id = ?', [a.id]);
  res.json({ ok: true });
}));

// Streaming autenticado de ativos: aceita Bearer (API) ou token de curta duração na query (elemento <video>/<img>).
app.get('/api/assets/:id/content', wrap(async (req, res) => {
  const a = get('SELECT * FROM uploaded_assets WHERE id = ?', [req.params.id]);
  if (!a) throw new HttpError(404, 'Arquivo não encontrado.');
  let userId = null;
  const header = String(req.headers.authorization || '');
  if (header.startsWith('Bearer ')) {
    const { verifyToken } = await import('./auth.mjs');
    const payload = verifyToken(header.slice(7).trim());
    if (payload?.sub) userId = payload.sub;
  }
  if (!userId && req.query.t) {
    const payload = verifyAssetToken(String(req.query.t));
    if (payload?.purpose === 'asset' && payload.asset === a.id) userId = payload.sub;
  }
  if (!userId || userId !== a.user_id) throw new HttpError(403, 'Acesso negado a este arquivo.');
  const file = assetFilePath(a);
  if (!fs.existsSync(file)) throw new HttpError(404, 'Arquivo ausente no armazenamento.');
  res.setHeader('Content-Type', a.mime);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.setHeader('Content-Disposition', `inline; filename="${String(a.original_name).replace(/["\r\n]/g, '_')}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  fs.createReadStream(file).pipe(res);
}));

// ---------- Projetos / galeria ----------
function serializeProject(p) {
  const cover = p.cover_asset_id ? get('SELECT id FROM uploaded_assets WHERE id = ?', [p.cover_asset_id]) : null;
  const data = parseJsonSafe(p.data_json, {});
  return {
    id: p.id, title: p.title, description: p.description, kind: p.kind, folder: p.folder ?? data.folder ?? null,
    styleId: p.style_id, modelId: p.model_id, status: p.status, isDemo: !!p.is_demo,
    coverUrl: cover ? `/api/assets/${cover.id}/content` : (p.style_id ? `/api/styles/${encodeURIComponent(p.style_id)}/art.svg` : null),
    createdAt: p.created_at, updatedAt: p.updated_at,
  };
}

app.get('/api/projects', requireAuth, wrap(async (req, res) => {
  const filters = [];
  const params = [req.user.id];
  if (req.query.styleId) { filters.push('style_id = ?'); params.push(String(req.query.styleId)); }
  if (req.query.modelId) { filters.push('model_id = ?'); params.push(String(req.query.modelId)); }
  if (req.query.status) { filters.push('status = ?'); params.push(String(req.query.status)); }
  if (req.query.folder) { filters.push('folder = ?'); params.push(String(req.query.folder)); }
  if (req.query.from) { filters.push('created_at >= ?'); params.push(String(req.query.from)); }
  if (req.query.to) { filters.push('created_at <= ?'); params.push(String(req.query.to)); }
  const where = filters.length ? ` AND ${filters.join(' AND ')}` : '';
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 40));
  const page = Math.max(1, Number(req.query.page) || 1);
  const rows = all(`SELECT * FROM projects WHERE user_id = ?${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`, [...params, limit, (page - 1) * limit]);
  const total = get(`SELECT COUNT(*) AS c FROM projects WHERE user_id = ?${where}`, params).c;
  const projects = rows.map(serializeProject);
  res.json({ projects, total, page, limit, folders: all('SELECT name FROM folder_paths WHERE user_id = ? ORDER BY name', [req.user.id]).map((f) => f.name) });
}));

app.post('/api/projects', requireAuth, wrap(async (req, res) => {
  const title = str(req.body.title, 120) || 'Projeto sem título';
  const ts = nowIso();
  const id = uid('prj_');
  run(
    `INSERT INTO projects (id, user_id, title, description, kind, folder, style_id, model_id, status, data_json, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, req.user.id, title, str(req.body.description, 500) || null, str(req.body.kind, 30) || 'manual', str(req.body.folder, 60) || null,
     str(req.body.styleId, 60) || null, str(req.body.modelId, 80) || null, 'draft', JSON.stringify(req.body.data || {}), ts, ts],
  );
  res.status(201).json({ project: serializeProject(get('SELECT * FROM projects WHERE id = ?', [id])) });
}));

app.get('/api/projects/:id', requireAuth, wrap(async (req, res) => {
  const p = get('SELECT * FROM projects WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!p) throw new HttpError(404, 'Projeto não encontrado.');
  const gens = all('SELECT * FROM generations WHERE project_id = ? AND user_id = ? ORDER BY created_at DESC', [p.id, req.user.id]);
  res.json({ project: serializeProject(p), data: parseJsonSafe(p.data_json, {}), generations: gens.map((g) => genView(req, g, false)) });
}));

app.patch('/api/projects/:id', requireAuth, wrap(async (req, res) => {
  const p = get('SELECT * FROM projects WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!p) throw new HttpError(404, 'Projeto não encontrado.');
  const title = req.body.title !== undefined ? str(req.body.title, 120) : p.title;
  if (!title) throw new HttpError(400, 'O nome do projeto não pode ficar vazio.');
  const folder = req.body.folder !== undefined ? (str(req.body.folder, 60) || null) : p.folder;
  const description = req.body.description !== undefined ? str(req.body.description, 500) : p.description;
  run('UPDATE projects SET title = ?, folder = ?, description = ?, updated_at = ? WHERE id = ?', [title, folder, description, nowIso(), p.id]);
  if (folder) run('INSERT OR IGNORE INTO folder_paths (id, user_id, name, created_at) VALUES (?,?,?,?)', [uid('fld_'), req.user.id, folder, nowIso()]);
  res.json({ project: serializeProject(get('SELECT * FROM projects WHERE id = ?', [p.id])) });
}));

app.delete('/api/projects/:id', requireAuth, wrap(async (req, res) => {
  const p = get('SELECT * FROM projects WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!p) throw new HttpError(404, 'Projeto não encontrado.');
  run('DELETE FROM projects WHERE id = ?', [p.id]);
  run('UPDATE generations SET project_id = NULL WHERE project_id = ? AND user_id = ?', [p.id, req.user.id]);
  res.json({ ok: true });
}));

app.post('/api/projects/:id/duplicate', requireAuth, wrap(async (req, res) => {
  const p = get('SELECT * FROM projects WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!p) throw new HttpError(404, 'Projeto não encontrado.');
  const id = uid('prj_');
  const ts = nowIso();
  run(
    `INSERT INTO projects (id, user_id, title, description, kind, folder, style_id, model_id, status, data_json, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, req.user.id, `${p.title} (cópia)`.slice(0, 120), p.description, p.kind, p.folder, p.style_id, p.model_id, 'draft', p.data_json, ts, ts],
  );
  res.status(201).json({ project: serializeProject(get('SELECT * FROM projects WHERE id = ?', [id])) });
}));

app.get('/api/folders', requireAuth, wrap(async (req, res) => {
  res.json({ folders: all('SELECT name FROM folder_paths WHERE user_id = ? ORDER BY name', [req.user.id]).map((f) => f.name) });
}));

// ---------- Personagens ----------
function serializeCharacter(c, req, userId) {
  return {
    id: c.id, name: c.name, description: c.description, appearance: c.appearance, clothing: c.clothing,
    visualTraits: c.visual_traits, dominantColors: c.dominant_colors, continuityNotes: c.continuity_notes,
    assetIds: parseJsonSafe(c.asset_ids_json, []),
    images: parseJsonSafe(c.asset_ids_json, []).map((aid) => {
      const a = get('SELECT id FROM uploaded_assets WHERE id = ? AND user_id = ?', [aid, userId]);
      return a ? { assetId: a.id, url: publicAssetUrl(req, a.id, userId, '6h') } : null;
    }).filter(Boolean),
    createdAt: c.created_at, updatedAt: c.updated_at,
  };
}

app.get('/api/characters', requireAuth, wrap(async (req, res) => {
  const rows = all('SELECT * FROM characters WHERE user_id = ? ORDER BY created_at DESC', [req.user.id]);
  res.json({ characters: rows.map((c) => serializeCharacter(c, req, req.user.id)) });
}));

app.post('/api/characters', requireAuth, wrap(async (req, res) => {
  const name = str(req.body.name, 80);
  if (!name) throw new HttpError(400, 'Informe um nome para o personagem.');
  const assetIds = Array.isArray(req.body.assetIds) ? req.body.assetIds.slice(0, 8).map((x) => String(x)) : [];
  for (const aid of assetIds) {
    if (!get('SELECT id FROM uploaded_assets WHERE id = ? AND user_id = ? AND kind = ?', [aid, req.user.id, 'image'])) {
      throw new HttpError(400, 'Uma das imagens de referência não pertence à sua conta.');
    }
  }
  const id = uid('chr_');
  const ts = nowIso();
  run(
    `INSERT INTO characters (id, user_id, name, description, appearance, clothing, visual_traits, dominant_colors, continuity_notes, asset_ids_json, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, req.user.id, name, str(req.body.description, 600) || null, str(req.body.appearance, 400) || null, str(req.body.clothing, 400) || null,
     str(req.body.visualTraits, 400) || null, str(req.body.dominantColors, 200) || null, str(req.body.continuityNotes, 400) || null, JSON.stringify(assetIds), ts, ts],
  );
  res.status(201).json({ character: serializeCharacter(get('SELECT * FROM characters WHERE id = ?', [id]), req, req.user.id) });
}));

app.patch('/api/characters/:id', requireAuth, wrap(async (req, res) => {
  const c = get('SELECT * FROM characters WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!c) throw new HttpError(404, 'Personagem não encontrado.');
  let assetIds = parseJsonSafe(c.asset_ids_json, []);
  if (Array.isArray(req.body.assetIds)) {
    assetIds = req.body.assetIds.slice(0, 8).map((x) => String(x));
    for (const aid of assetIds) {
      if (!get('SELECT id FROM uploaded_assets WHERE id = ? AND user_id = ? AND kind = ?', [aid, req.user.id, 'image'])) {
        throw new HttpError(400, 'Uma das imagens de referência não pertence à sua conta.');
      }
    }
  }
  const pick = (key, col, max) => (req.body[key] !== undefined ? (str(req.body[key], max) || null) : c[col]);
  run(
    `UPDATE characters SET name = ?, description = ?, appearance = ?, clothing = ?, visual_traits = ?, dominant_colors = ?, continuity_notes = ?, asset_ids_json = ?, updated_at = ? WHERE id = ?`,
    [str(req.body.name, 80) || c.name, pick('description', 'description', 600), pick('appearance', 'appearance', 400), pick('clothing', 'clothing', 400),
     pick('visualTraits', 'visual_traits', 400), pick('dominantColors', 'dominant_colors', 200), pick('continuityNotes', 'continuity_notes', 400), JSON.stringify(assetIds), nowIso(), c.id],
  );
  res.json({ character: serializeCharacter(get('SELECT * FROM characters WHERE id = ?', [c.id]), req, req.user.id) });
}));

app.delete('/api/characters/:id', requireAuth, wrap(async (req, res) => {
  const c = get('SELECT * FROM characters WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!c) throw new HttpError(404, 'Personagem não encontrado.');
  run('DELETE FROM characters WHERE id = ?', [c.id]);
  res.json({ ok: true });
}));

// ---------- Configurações ----------
app.get('/api/settings', requireAuth, wrap(async (req, res) => {
  res.json({ settings: settingsFor(req.user.id), user: viewUser(req, req.user) });
}));

app.patch('/api/settings', requireAuth, wrap(async (req, res) => {
  const s = settingsFor(req.user.id);
  const b = req.body || {};
  const bool = (v, f) => (v === undefined ? f : (v === true || v === 1 || v === '1' ? 1 : 0));
  run(
    `UPDATE user_settings SET theme = ?, language = ?, notify_generation = ?, notify_billing = ?, notify_news = ?, default_model_id = ?, default_resolution = ?, default_style_id = ?, privacy_share_analytics = ?, updated_at = ? WHERE user_id = ?`,
    [['dark', 'light'].includes(b.theme) ? b.theme : s.theme, str(b.language, 10) || s.language, bool(b.notifyGeneration, s.notify_generation), bool(b.notifyBilling, s.notify_billing),
     bool(b.notifyNews, s.notify_news), b.defaultModelId !== undefined ? (str(b.defaultModelId, 80) || null) : s.default_model_id,
     b.defaultResolution !== undefined ? (RESOLUTION_ORDER.includes(String(b.defaultResolution)) ? String(b.defaultResolution) : s.default_resolution) : s.default_resolution,
     b.defaultStyleId !== undefined ? (str(b.defaultStyleId, 60) || null) : s.default_style_id, bool(b.privacyShareAnalytics, s.privacy_share_analytics), nowIso(), req.user.id],
  );
  if (b.displayName !== undefined && str(b.displayName, 80)) {
    run('UPDATE profiles SET display_name = ?, updated_at = ? WHERE id = ?', [str(b.displayName, 80), nowIso(), req.user.id]);
  }
  res.json({ settings: settingsFor(req.user.id), user: viewUser(req, loadUserById(req.user.id)) });
}));

app.get('/api/account/export', requireAuth, wrap(async (req, res) => {
  const id = req.user.id;
  res.json({
    exportedAt: nowIso(),
    profile: viewUser(req, req.user),
    settings: settingsFor(id),
    wallet: walletSummary(req.user),
    transactions: listTransactions(id, 500),
    projects: all('SELECT * FROM projects WHERE user_id = ?', [id]),
    generations: all('SELECT * FROM generations WHERE user_id = ?', [id]),
    characters: all('SELECT * FROM characters WHERE user_id = ?', [id]),
    assets: all('SELECT id, kind, original_name, mime, size_bytes, duration_sec, created_at FROM uploaded_assets WHERE user_id = ?', [id]),
    payments: listUserPayments(id),
  });
}));

// ---------- Editor ----------
app.get('/api/editor/capabilities', requireAuth, wrap(async (req, res) => {
  res.json({ capabilities: editorCapabilities() });
}));

app.post('/api/editor/render', requireAuth, rateLimit({ key: 'render', limit: 20, windowMs: 60000 }), wrap(async (req, res) => {
  const limits = effectiveLimits(req.user.plan_id, isSpecialAccount(req.user));
  const out = await renderTimeline(req.user, req.body || {}, { maxDurationSec: limits.maxDurationSec, maxResolution: limits.maxResolution });
  const asset = get('SELECT * FROM uploaded_assets WHERE id = ?', [out.assetId]);
  res.status(201).json({ render: { ...out, url: publicAssetUrl(req, asset.id, req.user.id, '6h') } });
}));

// ---------- Áudio: narração real (OpenAI TTS) ----------
app.post('/api/audio/tts', requireAuth, rateLimit({ key: 'tts', limit: 20, windowMs: 60000 }), wrap(async (req, res) => {
  if (!process.env.OPENAI_API_KEY) {
    throw new HttpError(503, 'Narração com voz sintética indisponível: configure OPENAI_API_KEY no servidor. Nenhum crédito foi descontado.', 'tts_unavailable', { requiredEnv: ['OPENAI_API_KEY'] });
  }
  const text = str(req.body.text, 3000);
  if (!text) throw new HttpError(400, 'Informe o texto da narração.');
  const voice = ['alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer'].includes(String(req.body.voice)) ? String(req.body.voice) : 'nova';
  const r = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-4o-mini-tts', voice, input: text, response_format: 'mp3' }),
  });
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    throw new HttpError(502, `Falha na narração (${r.status}): ${t.slice(0, 200)}`, 'tts_failed');
  }
  const bytes = Buffer.from(await r.arrayBuffer());
  const assetId = uid('ast_');
  const storedName = `${assetId}.mp3`;
  fs.writeFileSync(path.join(UPLOAD_DIR, storedName), bytes);
  const asset = saveAssetRow({ assetId, userId: req.user.id, kind: 'audio', originalName: `narracao-${voice}.mp3`, mime: 'audio/mpeg', size: bytes.length, durationSec: probeDuration(path.join(UPLOAD_DIR, storedName), 'audio/mpeg'), storedName });
  res.status(201).json({ asset: serializeAsset(asset, req, req.user.id) });
}));

// ---------- Assinaturas e pagamentos ----------
app.get('/api/billing/status', requireAuth, wrap(async (req, res) => {
  res.json({ ...billingStatus(), plans: publicPlans(), subscription: walletSummary(req.user).subscription });
}));

app.post('/api/billing/pix', requireAuth, rateLimit({ key: 'pix', limit: 15, windowMs: 60000 }), wrap(async (req, res) => {
  const out = await createPixPayment(req, req.user, str(req.body.planId, 30));
  res.status(201).json(out);
}));

app.post('/api/billing/subscribe', requireAuth, rateLimit({ key: 'sub', limit: 15, windowMs: 60000 }), wrap(async (req, res) => {
  const out = await createSubscriptionCheckout(req, req.user, str(req.body.planId, 30));
  res.status(201).json(out);
}));

app.post('/api/billing/cancel', requireAuth, wrap(async (req, res) => {
  res.json(cancelUserSubscription(req.user.id, true));
}));

app.get('/api/billing/payments', requireAuth, wrap(async (req, res) => {
  res.json({ payments: listUserPayments(req.user.id), status: billingStatus() });
}));

// Webhook do Mercado Pago — assinatura HMAC validada e processamento idempotente.
const mercadoPagoWebhook = wrap(async (req, res) => {
  try {
    const out = await handleMercadoPagoWebhook(req);
    res.json(out);
  } catch (err) {
    const status = err.status && err.status < 500 ? err.status : 500;
    res.status(status).json({ error: err.message || 'Falha no processamento do webhook.' });
  }
});
app.post('/api/payments/webhook', mercadoPagoWebhook);
app.post('/api/billing/webhook/mercadopago', mercadoPagoWebhook);

// ---------- Painel administrativo ----------
app.use('/api/admin', requireAuth, requireAdmin);

app.get('/api/admin/overview', wrap(async (req, res) => {
  const count = (sql, params = []) => get(sql, params)?.c ?? 0;
  const demoCount = count("SELECT COUNT(*) c FROM generations WHERE is_demo = 0 AND status = 'completed'");
  const rows = all('SELECT cost_credits, status, created_at FROM generations WHERE is_demo = 0');
  res.json({
    metrics: {
      totalUsers: count('SELECT COUNT(*) c FROM profiles'),
      totalVideosGenerated: demoCount,
      runningTasks: count("SELECT COUNT(*) c FROM generation_jobs WHERE status IN ('queued','processing')"),
      failedTasks: count("SELECT COUNT(*) c FROM generation_jobs WHERE status = 'failed'"),
      creditsConsumed: rows.filter((r) => r.status === 'completed').reduce((s, r) => s + (r.cost_credits || 0), 0),
      activeSubscriptions: count("SELECT COUNT(*) c FROM subscriptions WHERE status = 'active'"),
      revenueRegistered: all("SELECT amount FROM payments WHERE status = 'paid'").reduce((s, r) => s + (r.amount || 0), 0),
      revenueCurrency: 'BRL',
      estimatedCostUsd: Number(all("SELECT estimated_cost_usd_5s, duration_sec FROM generations g JOIN ai_models m ON m.id = g.model_id WHERE g.status = 'completed'").reduce((s, r) => s + ((r.estimated_cost_usd_5s || 0) * Math.ceil((r.duration_sec || 0) / 5)), 0).toFixed(2)),
    },
    providers: listProviders(),
    generationsByStatus: all('SELECT status, COUNT(*) c FROM generations GROUP BY status'),
  });
}));

app.get('/api/admin/users', wrap(async (req, res) => {
  const q = str(req.query.q, 80).toLowerCase();
  const rows = q
    ? all('SELECT * FROM profiles WHERE lower(email) LIKE ? OR lower(display_name) LIKE ? ORDER BY created_at DESC LIMIT 100', [`%${q}%`, `%${q}%`])
    : all('SELECT * FROM profiles ORDER BY created_at DESC LIMIT 100');
  res.json({
    users: rows.map((u) => ({
      ...viewUser(req, u),
      wallet: walletSummary(u),
      subscriptions: all('SELECT * FROM subscriptions WHERE user_id = ? ORDER BY created_at DESC LIMIT 5', [u.id]),
    })),
  });
}));

app.post('/api/admin/users/:id/credits', wrap(async (req, res) => {
  const target = loadUserById(req.params.id);
  if (!target) throw new HttpError(404, 'Usuário não encontrado.');
  const amount = Number(req.body.amount);
  if (!Number.isFinite(amount) || amount === 0) throw new HttpError(400, 'Informe uma quantidade de créditos diferente de zero.');
  const bucket = ['daily', 'monthly'].includes(String(req.body.bucket)) ? String(req.body.bucket) : 'monthly';
  adminAdjustCredits(target.id, Math.trunc(amount), bucket, str(req.body.note, 200) || 'Ajuste administrativo', req.user.id);
  res.json({ user: publicUser(loadUserById(target.id)), wallet: walletSummary(loadUserById(target.id)) });
}));

app.post('/api/admin/users/:id/plan', wrap(async (req, res) => {
  const target = loadUserById(req.params.id);
  if (!target) throw new HttpError(404, 'Usuário não encontrado.');
  const planId = String(req.body.planId || '');
  if (!PLAN_ORDER.includes(planId)) throw new HttpError(400, 'Plano inválido.');
  if (isSpecialAccount(target)) throw new HttpError(403, 'Contas administrativas especiais não podem ser alteradas por este endpoint.');
  // Um admin comum nunca pode atribuir privilégio especial a ninguém — contas especiais só vêm da configuração segura do servidor.
  run('UPDATE profiles SET plan_id = ?, role = ?, updated_at = ? WHERE id = ?', [planId, req.body.role === 'admin' ? 'admin' : 'user', nowIso(), target.id]);
  logAdminAction(req.user.id, 'plano_alterado', target.id, { planId, role: req.body.role === 'admin' ? 'admin' : 'user' });
  res.json({ user: publicUser(loadUserById(target.id)) });
}));

app.get('/api/admin/providers', wrap(async (req, res) => {
  res.json({ providers: listProviders(), models: listModels() });
}));

app.patch('/api/admin/providers/:id', wrap(async (req, res) => {
  const p = get('SELECT * FROM ai_providers WHERE id = ?', [req.params.id]);
  if (!p) throw new HttpError(404, 'Provedor não encontrado.');
  const status = ['active', 'disabled'].includes(req.body.status) ? req.body.status : p.status;
  upsertProvider({ id: p.id, name: p.name, kind: p.kind, status, capabilities: parseJsonSafe(p.capabilities_json, []), requiredEnv: req.body.requiredEnv ?? p.required_env, docsUrl: p.docs_url });
  logAdminAction(req.user.id, 'provedor_atualizado', p.id, { status });
  res.json({ provider: listProviders().find((x) => x.id === p.id) });
}));

app.patch('/api/admin/models/:id', wrap(async (req, res) => {
  const m = get('SELECT * FROM ai_models WHERE id = ?', [req.params.id]);
  if (!m) throw new HttpError(404, 'Modelo não encontrado.');
  const b = req.body || {};
  upsertModel({
    id: m.id, providerId: m.provider_id, name: b.name ?? m.name,
    modalities: b.modalities ?? parseJsonSafe(m.modalities_json, []),
    resolutions: b.resolutions ?? parseJsonSafe(m.resolutions_json, []),
    durations: b.durations ?? parseJsonSafe(m.durations_json, []),
    maxDurationSec: b.maxDurationSec ?? m.max_duration_sec,
    supportsReferenceImages: b.supportsReferenceImages ?? m.supports_reference_images,
    supportsVideoInput: b.supportsVideoInput ?? m.supports_video_input,
    supportsAudio: b.supportsAudio ?? m.supports_audio,
    estimatedCostUsd5s: b.estimatedCostUsd5s ?? m.estimated_cost_usd_5s,
    qualityTier: b.qualityTier ?? m.quality_tier,
    status: ['active', 'disabled'].includes(b.status) ? b.status : m.status,
    mapping: b.mapping ?? parseJsonSafe(m.mapping_json, {}),
  });
  logAdminAction(req.user.id, 'modelo_atualizado', m.id, { status: b.status ?? m.status, modalities: b.modalities });
  res.json({ model: listModels().find((x) => x.id === m.id) });
}));

app.get('/api/admin/styles', wrap(async (req, res) => {
  res.json({ styles: all('SELECT * FROM style_presets ORDER BY category, sort, name') });
}));

app.post('/api/admin/styles', wrap(async (req, res) => {
  const name = str(req.body.name, 80);
  const category = str(req.body.category, 60);
  const promptHint = str(req.body.promptHint, 300);
  if (!name || !category || !promptHint) throw new HttpError(400, 'Nome, categoria e prompt auxiliar são obrigatórios.');
  const id = str(req.body.id, 60).toLowerCase().replace(/[^a-z0-9-]+/g, '-') || uid('sty_');
  if (get('SELECT id FROM style_presets WHERE id = ?', [id])) throw new HttpError(409, 'Já existe um estilo com este identificador.');
  const ts = nowIso();
  run(
    `INSERT INTO style_presets (id, name, category, description, prompt_hint, palette_json, motif, is_home, sort, active, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, name, category, str(req.body.description, 400) || null, promptHint, JSON.stringify(req.body.palette || ['#8257FF', '#477BFF', '#11131D', '#FFFFFF']), null, req.body.isHome ? 1 : 0, Number(req.body.sort) || 100, 1, ts, ts],
  );
  logAdminAction(req.user.id, 'estilo_criado', id, { name, category });
  res.status(201).json({ style: get('SELECT * FROM style_presets WHERE id = ?', [id]) });
}));

app.patch('/api/admin/styles/:id', wrap(async (req, res) => {
  const s = get('SELECT * FROM style_presets WHERE id = ?', [req.params.id]);
  if (!s) throw new HttpError(404, 'Estilo não encontrado.');
  const b = req.body || {};
  run(
    `UPDATE style_presets SET name = ?, category = ?, description = ?, prompt_hint = ?, is_home = ?, sort = ?, active = ?, updated_at = ? WHERE id = ?`,
    [str(b.name, 80) || s.name, str(b.category, 60) || s.category, b.description !== undefined ? str(b.description, 400) : s.description,
     b.promptHint !== undefined ? (str(b.promptHint, 300) || s.prompt_hint) : s.prompt_hint, b.isHome !== undefined ? (b.isHome ? 1 : 0) : s.is_home,
     b.sort !== undefined ? Number(b.sort) || s.sort : s.sort, b.active !== undefined ? (b.active ? 1 : 0) : s.active, nowIso(), s.id],
  );
  logAdminAction(req.user.id, 'estilo_atualizado', s.id, { active: b.active, name: b.name });
  res.json({ style: get('SELECT * FROM style_presets WHERE id = ?', [s.id]) });
}));

app.get('/api/admin/jobs', wrap(async (req, res) => {
  const status = req.query.status ? String(req.query.status) : null;
  const rows = status
    ? all('SELECT j.*, g.prompt, g.mode, g.cost_credits, g.resolution, g.duration_sec FROM generation_jobs j JOIN generations g ON g.id = j.generation_id WHERE j.status = ? ORDER BY j.created_at DESC LIMIT 100', [status])
    : all('SELECT j.*, g.prompt, g.mode, g.cost_credits, g.resolution, g.duration_sec FROM generation_jobs j JOIN generations g ON g.id = j.generation_id ORDER BY j.created_at DESC LIMIT 100');
  res.json({ jobs: rows });
}));

app.get('/api/admin/payments', wrap(async (req, res) => {
  res.json({
    payments: all('SELECT p.*, pr.email FROM payments p LEFT JOIN profiles pr ON pr.id = p.user_id ORDER BY p.created_at DESC LIMIT 100'),
    subscriptions: all('SELECT s.*, pr.email FROM subscriptions s LEFT JOIN profiles pr ON pr.id = s.user_id ORDER BY s.created_at DESC LIMIT 100'),
    billing: billingStatus(),
  });
}));

app.get('/api/admin/logs', wrap(async (req, res) => {
  res.json({ logs: all('SELECT l.*, p.email AS actor_email FROM admin_logs l LEFT JOIN profiles p ON p.id = l.actor_id ORDER BY l.created_at DESC LIMIT 200') });
}));

app.get('/api/admin/reports', wrap(async (req, res) => {
  res.json({
    creditsByType: all('SELECT type, bucket, SUM(amount) total, COUNT(*) c FROM credit_transactions GROUP BY type, bucket'),
    generationsByModel: all('SELECT model_id, status, COUNT(*) c, SUM(cost_credits) credits FROM generations GROUP BY model_id, status ORDER BY c DESC'),
    dailyGenerations: all("SELECT substr(created_at,1,10) day, COUNT(*) c, SUM(cost_credits) credits FROM generations GROUP BY day ORDER BY day DESC LIMIT 30"),
  });
}));

// ---------- Tratamento de erros da API ----------
app.use('/api', (req, res) => res.status(404).json({ error: 'Rota da API não encontrada.' }));

// Frontend estático (build do Vite) + fallback SPA
const DIST_DIR = path.join(process.cwd(), 'dist');
if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR, { index: false, maxAge: '1h' }));
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api')) return next();
    const index = path.join(DIST_DIR, 'index.html');
    if (fs.existsSync(index)) return res.sendFile(index);
    next();
  });
} else {
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api')) return next();
    return res.status(200).type('text/html; charset=utf-8').send(
      '<!doctype html><html lang="pt-BR"><body style="background:#090A10;color:#fff;font-family:system-ui;padding:40px"><h1>VISIONAI</h1><p>API em execução. Compile o frontend com <code>npm run build</code> para servir a interface.</p></body></html>',
    );
  });
}

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof HttpError || err instanceof SyntaxError) {
    const status = err.status || (err instanceof SyntaxError ? 400 : 500);
    return res.status(status).json({ error: err.message, code: err.code || undefined, details: err.details || undefined });
  }
  if (err && typeof err.code === 'string' && err.code.startsWith('SQLITE')) {
    return res.status(400).json({ error: 'Operação inválida no banco de dados.' });
  }
  const status = err?.status && Number.isInteger(err.status) ? err.status : 500;
  const msg = status >= 500 ? 'Erro interno no servidor.' : (err?.message || 'Requisição inválida.');
  if (status >= 500) console.error('[visionai] erro:', err);
  return res.status(status).json({ error: msg, code: err?.code || undefined, details: err?.details || undefined });
});

// ---------- Bootstrap ----------
async function main() {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  await initDb();
  await recoverInterruptedJobs();
  startWorker();
  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`[visionai] servidor em http://0.0.0.0:${PORT} | modo demonstração: ${demoMode() ? 'SIM (nenhum provedor de vídeo configurado)' : 'NÃO'}`);
  });
  const shutdown = () => {
    try { persist(true); } catch { /* ignore */ }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[visionai] falha ao iniciar:', err);
  process.exit(1);
});

export { app };

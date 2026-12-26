// Autenticação, sessão, contas especiais e proteção de rotas.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import { get, run, uid, nowIso, STORAGE_DIR } from './db.mjs';
import { effectiveLimits, getPlan } from './plans.mjs';

const SECRET_FILE = path.join(STORAGE_DIR, '.session-secret');
let cachedSecret = null;

function sessionSecret() {
  if (process.env.VISIONAI_SESSION_SECRET) return process.env.VISIONAI_SESSION_SECRET;
  if (cachedSecret) return cachedSecret;
  if (fs.existsSync(SECRET_FILE)) {
    cachedSecret = fs.readFileSync(SECRET_FILE, 'utf8').trim();
  } else {
    cachedSecret = crypto.randomBytes(48).toString('hex');
    fs.writeFileSync(SECRET_FILE, cachedSecret, { mode: 0o600 });
  }
  return cachedSecret;
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password, stored) {
  try {
    const [algo, salt, hash] = String(stored || '').split('$');
    if (algo !== 'scrypt' || !salt || !hash) return false;
    const candidate = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(hash, 'hex');
    if (candidate.length !== expected.length) return false;
    return crypto.timingSafeEqual(candidate, expected);
  } catch {
    return false;
  }
}

export function signToken(user) {
  return jwt.sign({ sub: user.id, email: user.email }, sessionSecret(), { expiresIn: '30d' });
}

export function verifyToken(token) {
  try {
    return jwt.verify(token, sessionSecret());
  } catch {
    return null;
  }
}

// ---------- Contas administrativas especiais (configuradas apenas no servidor) ----------
function envList(name) {
  return String(process.env[name] || '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
}

export function specialAdminIds() {
  return new Set(envList('VISIONAI_SPECIAL_ADMIN_IDS'));
}

export function specialAdminEmails() {
  return new Set(envList('VISIONAI_SPECIAL_ADMIN_EMAILS').map((e) => e.toLowerCase()));
}

export function adminEmails() {
  return new Set(envList('VISIONAI_ADMIN_EMAILS').map((e) => e.toLowerCase()));
}

/** A conta é uma das duas contas administrativas especiais? Verificado no servidor, nunca no cliente. */
export function isSpecialAccount(user) {
  if (!user) return false;
  const ids = specialAdminIds();
  if (ids.size && ids.has(user.id)) return true;
  const emails = specialAdminEmails();
  if (emails.size && emails.has(String(user.email || '').toLowerCase())) return true;
  return false;
}

/** Pode acessar o painel administrativo? */
export function isAdminAccount(user) {
  if (!user) return false;
  return user.role === 'admin' || isSpecialAccount(user) || adminEmails().has(String(user.email || '').toLowerCase());
}

export function publicUser(user) {
  if (!user) return null;
  const special = isSpecialAccount(user);
  const limits = effectiveLimits(user.plan_id, special);
  return {
    id: user.id,
    email: user.email,
    displayName: user.display_name,
    avatarUrl: user.avatar_url || null,
    role: user.role,
    planId: user.plan_id,
    planName: limits.planName || getPlan(user.plan_id).name,
    trialEndsAt: user.trial_ends_at,
    isSpecial: special,
    isAdmin: isAdminAccount(user),
    limits: {
      maxResolution: limits.maxResolution,
      maxDurationSec: limits.maxDurationSec,
      maxUploadDurationSec: limits.maxUploadDurationSec,
      creditsPer5s: limits.creditsPer5s,
      unlimitedCredits: !!limits.unlimitedCredits,
    },
    locale: user.locale,
    timezone: user.timezone,
    createdAt: user.created_at,
  };
}

export function loadUserById(id) {
  return get('SELECT * FROM profiles WHERE id = ?', [id]);
}

export function loadUserByEmail(email) {
  return get('SELECT * FROM profiles WHERE lower(email) = lower(?)', [email]);
}

/** Middleware: exige sessão válida. */
export function requireAuth(req, res, next) {
  const header = String(req.headers.authorization || '');
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : null;
  if (!token) return res.status(401).json({ error: 'Autenticação necessária.' });
  const payload = verifyToken(token);
  if (!payload || !payload.sub) return res.status(401).json({ error: 'Sessão inválida ou expirada.' });
  const user = loadUserById(payload.sub);
  if (!user) return res.status(401).json({ error: 'Conta não encontrada.' });
  req.user = user;
  next();
}

/** Middleware: exige painel administrativo (admin comum ou conta especial). */
export function requireAdmin(req, res, next) {
  if (!isAdminAccount(req.user)) {
    return res.status(403).json({ error: 'Acesso restrito ao painel administrativo.' });
  }
  next();
}

// ---------- Rate limiting simples em memória ----------
const buckets = new Map();

export function rateLimit({ key, limit, windowMs }) {
  // O limite só pode ser suspenso por processo de teste automatizado (NODE_ENV=test).
  // Em qualquer outro ambiente os limites valem integralmente.
  if (process.env.NODE_ENV === 'test' && process.env.VISIONAI_DISABLE_RATE_LIMIT === '1') {
    return (req, res, next) => next();
  }
  return (req, res, next) => {
    const id = `${key}:${req.ip || 'local'}`;
    const now = Date.now();
    let entry = buckets.get(id);
    if (!entry || entry.resetAt < now) {
      entry = { count: 0, resetAt: now + windowMs };
      buckets.set(id, entry);
    }
    entry.count += 1;
    if (entry.count > limit) {
      res.setHeader('Retry-After', Math.ceil((entry.resetAt - now) / 1000));
      return res.status(429).json({ error: 'Muitas requisições. Aguarde um instante e tente novamente.' });
    }
    next();
  };
}

export function logAdminAction(actorId, action, targetId, details) {
  run(
    `INSERT INTO admin_logs (id, actor_id, action, target_id, details_json, created_at) VALUES (?,?,?,?,?,?)`,
    [uid('log_'), actorId || null, action, targetId || null, details ? JSON.stringify(details) : null, nowIso()],
  );
}

export const newId = uid;

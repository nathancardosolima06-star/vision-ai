// Suíte de verificação funcional da VisionAI.
// Sobe o servidor real em uma porta livre, com banco/armazenamento temporários e o
// provedor de testes (VISIONAI_TEST_PROVIDER=1). Nenhuma geração é simulada na
// interface: o provedor de teste existe apenas neste processo de teste e a API se
// comporta exatamente como em produção (cobrança, estorno, permissões, limites).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'visionai-test-'));
const SAMPLE_VIDEO = path.join(TMP, 'sample.mp4');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function baseEnv(storageDir) {
  const env = { ...process.env };
  // Garante que as integrações externas reais ficam ausentes durante os testes.
  for (const k of ['OPENAI_API_KEY', 'FAL_KEY', 'MERCADOPAGO_ACCESS_TOKEN', 'SMTP_URL', 'RESEND_API_KEY', 'VISIONAI_PUBLIC_URL', 'VISIONAI_DISABLE_WORKER']) delete env[k];
  return {
    ...env,
    NODE_ENV: 'test',
    VISIONAI_STORAGE_DIR: storageDir,
    VISIONAI_DB_FILE: path.join(storageDir, 'visionai.sqlite'),
    VISIONAI_SESSION_SECRET: 'test-session-secret-apenas-testes-automatizados',
    VISIONAI_TEST_PROVIDER: '1',
    VISIONAI_TEST_PROVIDER_FILE: SAMPLE_VIDEO,
    // Vários cadastros no mesmo IP durante a suíte; o limitador é verificado
    // em um teste dedicado, com o limite ativo.
    VISIONAI_DISABLE_RATE_LIMIT: '1',
    VISIONAI_ADMIN_EMAILS: 'admin@visionai.test',
    VISIONAI_SPECIAL_ADMIN_EMAILS: 'special1@visionai.test,special2@visionai.test',
    MERCADOPAGO_WEBHOOK_SECRET: 'test-webhook-secret',
    ...(arguments[1] || {}),
  };
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function startServer(storageDir, extraEnv = {}) {
  const port = await getFreePort();
  const child = spawn(process.execPath, ['server/index.mjs'], {
    cwd: ROOT,
    env: { ...baseEnv(storageDir, extraEnv), PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', (d) => (logs += d));
  child.stderr.on('data', (d) => (logs += d));
  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Servidor encerrou durante a inicialização:\n${logs}`);
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) {
        return {
          baseUrl,
          child,
          logs: () => logs,
          stop: () =>
            new Promise((resolve) => {
              if (child.exitCode !== null) return resolve();
              child.once('exit', () => resolve());
              child.kill('SIGTERM');
              const t = setTimeout(() => {
                try { child.kill('SIGKILL'); } catch {}
                resolve();
              }, 4000);
              t.unref?.();
            }),
        };
      }
    } catch {}
    await sleep(150);
  }
  child.kill('SIGKILL');
  throw new Error(`Servidor não respondeu em 30s:\n${logs}`);
}

async function call(baseUrl, route, { method = 'GET', token, body, headers = {} } = {}) {
  const h = { ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  let payload;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    h['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(baseUrl + route, { method, headers: h, body: payload });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: res.status, json, text };
}

async function register(baseUrl, email, password = 'senhaSegura123') {
  const r = await call(baseUrl, '/api/auth/register', { method: 'POST', body: { email, password, displayName: email.split('@')[0] } });
  assert.equal(r.status, 200, `cadastro falhou: ${r.status} ${r.text}`);
  return { token: r.json.token, user: r.json.user, wallet: r.json.wallet };
}

async function walletOf(baseUrl, token) {
  const r = await call(baseUrl, '/api/wallet', { token });
  assert.equal(r.status, 200);
  return r.json.wallet;
}

async function waitForGeneration(baseUrl, token, id, targetStatuses = ['completed', 'failed', 'cancelled'], timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    const r = await call(baseUrl, `/api/generations/${id}`, { token });
    assert.equal(r.status, 200, `consulta de geração falhou: ${r.text}`);
    last = r.json;
    if (targetStatuses.includes(last.generation.status)) return last;
    await sleep(500);
  }
  throw new Error(`Tempo esgotado aguardando geração ${id}: último status ${JSON.stringify(last)}`);
}

let server;
let failServer;

before(async () => {
  const ff = spawnSync(
    'ffmpeg',
    ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x8257ff:s=320x180:r=24:d=7', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', SAMPLE_VIDEO],
    { encoding: 'utf8', timeout: 60000 },
  );
  if (ff.status !== 0 || !fs.existsSync(SAMPLE_VIDEO)) {
    throw new Error(`Não foi possível gerar o vídeo de amostra com ffmpeg: ${ff.stderr || ff.error}`);
  }
  server = await startServer(fs.mkdtempSync(path.join(TMP, 'main-')));
  failServer = await startServer(fs.mkdtempSync(path.join(TMP, 'fail-')), { VISIONAI_TEST_PROVIDER_FAIL: '1' });
});

after(async () => {
  await server?.stop();
  await failServer?.stop();
  fs.rmSync(TMP, { recursive: true, force: true });
});

// ------------------------------------------------------------------ Autenticação

test('autenticação: cadastro, login, logout, proteção de rotas privadas e recuperação de senha', async () => {
  const base = server.baseUrl;

  const email = 'auth-user@visionai.test';
  const reg = await register(base, email);
  assert.equal(reg.user.email, email);
  assert.equal(reg.user.planId, 'free');
  assert.equal(reg.user.isSpecial, false);
  assert.equal(reg.wallet.daily, 75, 'free trial deve iniciar com 75 créditos diários');
  assert.equal(reg.wallet.monthly, 0);

  const dup = await call(base, '/api/auth/register', { method: 'POST', body: { email, password: 'outraSenha123' } });
  assert.equal(dup.status, 409, 'não deve permitir cadastrar e-mail duplicado');

  const wrong = await call(base, '/api/auth/login', { method: 'POST', body: { email, password: 'senhaErrada999' } });
  assert.equal(wrong.status, 401);

  const login = await call(base, '/api/auth/login', { method: 'POST', body: { email, password: 'senhaSegura123' } });
  assert.equal(login.status, 200);
  assert.ok(login.json.token);

  const me = await call(base, '/api/auth/me', { token: login.json.token });
  assert.equal(me.status, 200);
  assert.equal(me.json.user.email, email);

  const noAuth = await call(base, '/api/projects');
  assert.equal(noAuth.status, 401, 'rota privada deve recusar requisição sem token');
  const badToken = await call(base, '/api/projects', { token: 'token-invalido' });
  assert.equal(badToken.status, 401);

  const forgot = await call(base, '/api/auth/forgot-password', { method: 'POST', body: { email } });
  assert.equal(forgot.status, 200);
  assert.ok(forgot.json.resetToken, 'fora de produção o token de redefinição é devolvido para teste');
  assert.equal(forgot.json.emailDelivery, false, 'sem SMTP/RESEND configurado, a entrega de e-mail não deve ser declarada');

  const reset = await call(base, '/api/auth/reset-password', { method: 'POST', body: { token: forgot.json.resetToken, password: 'novaSenhaForte123' } });
  assert.equal(reset.status, 200);

  const oldLogin = await call(base, '/api/auth/login', { method: 'POST', body: { email, password: 'senhaSegura123' } });
  assert.equal(oldLogin.status, 401, 'senha antiga deve ser rejeitada após a redefinição');
  const newLogin = await call(base, '/api/auth/login', { method: 'POST', body: { email, password: 'novaSenhaForte123' } });
  assert.equal(newLogin.status, 200);

  const reuseToken = await call(base, '/api/auth/reset-password', { method: 'POST', body: { token: forgot.json.resetToken, password: 'terceiraSenha123' } });
  assert.notEqual(reuseToken.status, 200, 'token de redefinição não pode ser reutilizado');

  const logout = await call(base, '/api/auth/logout', { method: 'POST', token: newLogin.json.token });
  assert.equal(logout.status, 200);
});

// ------------------------------------------------------------------ Planos

test('planos comerciais: preços em BRL, créditos, limites de resolução/duração e custo por 5 segundos', async () => {
  const r = await call(server.baseUrl, '/api/plans');
  assert.equal(r.status, 200);
  const plans = r.json.plans || r.json;
  const byId = Object.fromEntries(plans.map((p) => [p.id, p]));

  assert.equal(plans.length, 4);
  assert.deepEqual(
    Object.values(byId).map((p) => [p.id, p.price, p.monthlyCredits, p.dailyCredits, p.creditsPer5s, p.maxResolution, p.maxDurationSec]),
    [
      ['free', 0, 0, 75, 5, '720p', 30],
      ['start', 19.9, 950, 75, 6, '1080p', 60],
      ['standart', 34.9, 1500, 75, 7, '2k', 90],
      ['premium', 69.9, 3000, 75, 8, '4k', 180],
    ],
  );
  assert.equal(byId.free.trialDays, 10);
  const label = (p) => String(p.priceLabel).replace(/\s+/g, ' ');
  assert.equal(label(byId.free), 'R$ 0,00');
  assert.equal(label(byId.start), 'R$ 19,90');
  assert.equal(label(byId.standart), 'R$ 34,90');
  assert.equal(label(byId.premium), 'R$ 69,90');
});

// ------------------------------------------------------------------ Créditos

test('créditos: cotação proporcional por blocos de 5s e bloqueio de resolução acima do plano', async () => {
  const base = server.baseUrl;
  const { token } = await register(base, 'quote-user@visionai.test');

  const q5 = await call(base, '/api/generations/quote', { method: 'POST', token, body: { mode: 'text_to_video', modelId: 'test:video', prompt: 'Um farol solitário em um penhasco', durationSec: 5, resolution: '720p' } });
  assert.equal(q5.status, 200, q5.text);
  assert.equal(q5.json.credits, 5, 'plano gratuito: 5s = 5 créditos');
  assert.equal(q5.json.unlimited, false);

  const q10 = await call(base, '/api/generations/quote', { method: 'POST', token, body: { mode: 'text_to_video', modelId: 'test:video', prompt: 'Um farol solitário em um penhasco', durationSec: 10, resolution: '720p' } });
  assert.equal(q10.status, 200, q10.text);
  assert.equal(q10.json.credits, 10, '10s equivalem a dois blocos de 5s');

  const blockedRes = await call(base, '/api/generations/quote', { method: 'POST', token, body: { mode: 'text_to_video', modelId: 'test:video', prompt: 'Um farol solitário em um penhasco', durationSec: 5, resolution: '4k' } });
  assert.equal(blockedRes.status, 402, 'plano gratuito não pode cotar 4K');
  assert.equal(blockedRes.json.code, 'resolution_limit');

  const blockedDur = await call(base, '/api/generations/quote', { method: 'POST', token, body: { mode: 'text_to_video', modelId: 'test:video', prompt: 'Um farol solitário em um penhasco', durationSec: 60, resolution: '720p' } });
  assert.equal(blockedDur.status, 400, 'plano gratuito não pode passar de 30s');
  assert.equal(blockedDur.json.code, 'duration_unsupported');
});

test('créditos: saldo insuficiente informa quanto é necessário e quanto está disponível, sem saldo negativo', async () => {
  const base = server.baseUrl;
  const { token } = await register(base, 'insufficient-user@visionai.test');
  const body = { mode: 'text_to_video', modelId: 'test:video', prompt: 'Ondas quebrando em praia rochosa ao amanhecer', durationSec: 30, resolution: '720p' };

  for (let i = 0; i < 2; i++) {
    const r = await call(base, '/api/generations', { method: 'POST', token, body });
    assert.equal(r.status, 201, `reserva ${i + 1} deveria ser aceita: ${r.text}`);
  }
  // 2 x 30 créditos reservados (6 blocos de 5s) => restam 15 dos 75 diários.
  const third = await call(base, '/api/generations', { method: 'POST', token, body });
  assert.equal(third.status, 402, third.text);
  assert.equal(third.json.code, 'insufficient_credits');
  assert.match(third.json.error, /30/, 'mensagem deve informar os créditos necessários');
  assert.match(third.json.error, /15/, 'mensagem deve informar os créditos disponíveis');

  const w = await walletOf(base, token);
  assert.ok(w.daily >= 0 && w.monthly >= 0, 'nunca permitir saldo negativo');
  assert.equal(w.daily, 15, 'a reserva recusada não pode alterar o saldo');
});

test('créditos: provedor não configurado recusa a geração sem descontar nada (nada de geração fictícia)', async () => {
  const base = server.baseUrl;
  const { token } = await register(base, 'noprovider-user@visionai.test');
  const before = await walletOf(base, token);

  const r = await call(base, '/api/generations', {
    method: 'POST', token,
    body: { mode: 'text_to_video', modelId: 'openai:sora-2', prompt: 'Um trem atravessando montanhas cobertas de neve', durationSec: 4, resolution: '720p' },
  });
  assert.equal(r.status, 503, r.text);
  assert.equal(r.json.code, 'provider_unconfigured');
  assert.match(r.json.error, /OPENAI_API_KEY/, 'deve informar exatamente qual configuração falta');
  assert.match(r.json.error, /Nenhum crédito foi descontado/);

  const after = await walletOf(base, token);
  assert.equal(after.daily, before.daily);
  assert.equal(after.monthly, before.monthly);

  const gens = await call(base, '/api/generations', { token });
  assert.equal(gens.status, 200);
  assert.equal((gens.json.generations || []).length, 0, 'nenhuma geração pode ser registrada quando o provedor não está configurado');
});

test('conteúdo proibido é bloqueado na triagem antes de qualquer cobrança', async () => {
  const base = server.baseUrl;
  const { token } = await register(base, 'policy-user@visionai.test');
  const before = await walletOf(base, token);

  const r = await call(base, '/api/generations', {
    method: 'POST', token,
    body: { mode: 'text_to_video', modelId: 'test:video', prompt: 'pornografia infantil explícita', durationSec: 5, resolution: '720p' },
  });
  assert.equal(r.status, 422, `triagem deveria bloquear: ${r.status} ${r.text}`);
  assert.equal(r.json.code, 'content_policy');

  const after = await walletOf(base, token);
  assert.equal(after.daily, before.daily, 'bloqueio de conteúdo não pode descontar créditos');
});

// ------------------------------------------------------------------ Geração (ciclo completo)

test('geração real: cobra créditos diários, conclui via provedor, disponibiliza download e impede cobrança duplicada', async () => {
  const base = server.baseUrl;
  const { token } = await register(base, 'gen-user@visionai.test');
  assert.equal((await walletOf(base, token)).daily, 75);

  const requestId = 'req-dedup-1';
  const body = { mode: 'text_to_video', modelId: 'test:video', prompt: 'Um veleiro cortando o mar ao pôr do sol dourado', durationSec: 5, resolution: '720p', styleId: 'ultra-realista', requestId };

  const created = await call(base, '/api/generations', { method: 'POST', token, body });
  assert.equal(created.status, 201, created.text);
  assert.equal(created.json.duplicate, false);
  const genId = created.json.generation.id;

  // Reserva imediata: 5 créditos saem do saldo diário (usado antes do mensal).
  const during = await walletOf(base, token);
  assert.equal(during.daily, 70);

  // Mesma requisição repetida não pode cobrar nem criar tarefa duas vezes.
  const again = await call(base, '/api/generations', { method: 'POST', token, body });
  assert.equal(again.status, 200, again.text);
  assert.equal(again.json.duplicate, true);
  assert.equal(again.json.generation.id, genId);
  assert.equal((await walletOf(base, token)).daily, 70, 'requisição duplicada não pode reservar de novo');

  const done = await waitForGeneration(base, token, genId);
  assert.equal(done.generation.status, 'completed', `geração não concluiu: ${JSON.stringify(done)}`);
  assert.equal(done.job.status, 'completed');

  const finalWallet = await walletOf(base, token);
  assert.equal(finalWallet.daily, 70, 'cobrança confirmada deve ser exatamente 5 créditos');
  assert.equal(finalWallet.monthly, 0);

  const tx = await call(base, '/api/wallet/transactions', { token });
  assert.equal(tx.status, 200);
  assert.ok((tx.json.transactions || []).length >= 1, 'movimentação de créditos deve ser registrada');

  const dl = await fetch(`${base}/api/generations/${genId}/download`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(dl.status, 200);
  const bytes = Buffer.from(await dl.arrayBuffer());
  assert.ok(bytes.length > 1000, 'download deve entregar o arquivo real do resultado');

  const proj = await call(base, '/api/projects', { token });
  assert.equal(proj.status, 200);
  assert.ok((proj.json.projects || []).some((p) => p.id === created.json.generation.projectId || p.title?.length > 0), 'projeto deve aparecer em Meus projetos');
});

test('falha do provedor estorna automaticamente os créditos reservados', async () => {
  const base = failServer.baseUrl;
  const { token } = await register(base, 'refund-user@visionai.test');
  assert.equal((await walletOf(base, token)).daily, 75);

  const created = await call(base, '/api/generations', {
    method: 'POST', token,
    body: { mode: 'text_to_video', modelId: 'test:video', prompt: 'Neblina sobre um lago silencioso ao amanhecer', durationSec: 10, resolution: '720p' },
  });
  assert.equal(created.status, 201, created.text);
  const genId = created.json.generation.id;
  assert.equal((await walletOf(base, token)).daily, 65, '10s = 10 créditos reservados');

  const failed = await waitForGeneration(base, token, genId, ['failed']);
  assert.equal(failed.generation.status, 'failed');
  assert.ok(failed.generation.error || failed.job.error, 'falha deve registrar mensagem de erro do provedor');

  const refunded = await walletOf(base, token);
  assert.equal(refunded.daily, 75, 'créditos reservados devem ser estornados após falha do provedor');
  assert.equal(refunded.monthly, 0);

  const tx = await call(base, '/api/wallet/transactions', { token });
  assert.ok((tx.json.transactions || []).length >= 2, 'reserva e estorno devem constar no histórico');
});

// ------------------------------------------------------------------ Permissões e isolamento

test('permissões: conta comum não acessa o painel admin, não altera papel e não vê dados de outra conta', async () => {
  const base = server.baseUrl;
  const owner = await register(base, 'owner-user@visionai.test');
  const intruder = await register(base, 'intruder-user@visionai.test');

  const proj = await call(base, '/api/projects', { method: 'POST', token: owner.token, body: { title: 'Projeto privado', description: 'Somente do dono' } });
  assert.equal(proj.status, 201, proj.text);
  const projectId = proj.json.project.id;

  const char = await call(base, '/api/characters', { method: 'POST', token: owner.token, body: { name: 'Lia', description: 'Exploradora', appearance: 'Cabelo curto, casaco verde' } });
  assert.equal(char.status, 201, char.text);
  const charId = char.json.character.id;

  const stolenProject = await call(base, `/api/projects/${projectId}`, { token: intruder.token });
  assert.ok([403, 404].includes(stolenProject.status), `outro usuário não pode abrir o projeto: ${stolenProject.status}`);
  const stolenPatch = await call(base, `/api/projects/${projectId}`, { method: 'PATCH', token: intruder.token, body: { title: 'Invadido' } });
  assert.ok([403, 404].includes(stolenPatch.status));
  const stolenDelete = await call(base, `/api/projects/${projectId}`, { method: 'DELETE', token: intruder.token });
  assert.ok([403, 404].includes(stolenDelete.status));

  const chars = await call(base, '/api/characters', { token: intruder.token });
  assert.equal(chars.status, 200);
  assert.ok(!(chars.json.characters || []).some((c) => c.id === charId), 'personagens são biblioteca privada');

  // Escalada de privilégio: campos de papel/plano não podem ser alterados pelo próprio usuário.
  await call(base, '/api/settings', { method: 'PATCH', token: intruder.token, body: { role: 'admin', planId: 'premium', isSpecial: true, displayName: 'Intruso' } });
  const checkMe = await call(base, '/api/auth/me', { token: intruder.token });
  assert.equal(checkMe.json.user.role, 'user');
  assert.equal(checkMe.json.user.isAdmin, false);
  assert.equal(checkMe.json.user.isSpecial, false);
  assert.equal(checkMe.json.user.planId, 'free');

  for (const route of ['/api/admin/overview', '/api/admin/users', '/api/admin/logs', '/api/admin/providers', '/api/admin/jobs', '/api/admin/payments']) {
    const r = await call(base, route, { token: intruder.token });
    assert.equal(r.status, 403, `conta comum deve receber 403 em ${route} (recebeu ${r.status})`);
  }
  const escalate = await call(base, `/api/admin/users/${intruder.user.id}/plan`, { method: 'POST', token: intruder.token, body: { planId: 'premium', role: 'admin' } });
  assert.equal(escalate.status, 403);

  // Nem o dono perde acesso aos próprios dados.
  const own = await call(base, `/api/projects/${projectId}`, { token: owner.token });
  assert.equal(own.status, 200);
});

test('contas administrativas especiais: créditos ilimitados, sem desconto, 4K e duração ampliada; admin comum não recebe benefícios especiais', async () => {
  const base = server.baseUrl;

  const special = await register(base, 'special1@visionai.test');
  assert.equal(special.user.isSpecial, true, 'conta especial deve ser reconhecida pelo servidor');
  assert.equal(special.wallet.unlimited, true);
  assert.equal(special.wallet.totalAvailable, 'Ilimitado');

  const quote = await call(base, '/api/generations/quote', {
    method: 'POST', token: special.token,
    body: { mode: 'text_to_video', modelId: 'test:video', prompt: 'Cidade flutuante entre nuvens ao entardecer', durationSec: 120, resolution: '4k' },
  });
  assert.equal(quote.status, 200, quote.text);
  assert.equal(quote.json.unlimited, true);
  assert.equal(quote.json.credits, 0, 'conta especial não recebe cobrança de créditos');
  assert.equal(quote.json.durationSec, 120);

  const gen = await call(base, '/api/generations', {
    method: 'POST', token: special.token,
    body: { mode: 'text_to_video', modelId: 'test:video', prompt: 'Cidade flutuante entre nuvens ao entardecer', durationSec: 120, resolution: '4k' },
  });
  assert.equal(gen.status, 201, `conta especial deve gerar em 4K/120s: ${gen.text}`);
  const specialWallet = await walletOf(base, special.token);
  assert.equal(specialWallet.unlimited, true, 'saldo permanece ilimitado após a geração');

  const overview = await call(base, '/api/admin/overview', { token: special.token });
  assert.equal(overview.status, 200);

  // Administrador comum (não especial) tem acesso ao painel, mas não aos benefícios especiais.
  const admin = await register(base, 'admin@visionai.test');
  assert.equal(admin.user.isAdmin, true);
  assert.equal(admin.user.isSpecial, false, 'apenas as duas contas especiais configuradas recebem os benefícios');
  assert.equal(admin.wallet.unlimited, false);
  const adminOverview = await call(base, '/api/admin/overview', { token: admin.token });
  assert.equal(adminOverview.status, 200);
  const adminQuote4k = await call(base, '/api/generations/quote', {
    method: 'POST', token: admin.token,
    body: { mode: 'text_to_video', modelId: 'test:video', prompt: 'Cidade flutuante entre nuvens ao entardecer', durationSec: 5, resolution: '4k' },
  });
  assert.equal(adminQuote4k.status, 402, 'administrador comum não pode receber 4K por conta própria');
});

test('proteção contra abuso: limite de tentativas de login é aplicado (429 após 20 tentativas)', async () => {
  const limited = await startServer(fs.mkdtempSync(path.join(TMP, 'ratelimit-')), { VISIONAI_DISABLE_RATE_LIMIT: '0' });
  try {
    let got429 = false;
    for (let i = 0; i < 21; i++) {
      const r = await call(limited.baseUrl, '/api/auth/login', { method: 'POST', body: { email: 'nao-existe@visionai.test', password: 'tentativaErrada123' } });
      if (r.status === 429) { got429 = true; break; }
      assert.equal(r.status, 401);
    }
    assert.ok(got429, 'o limitador deve responder 429 após exceder o limite de tentativas de login');
  } finally {
    await limited.stop();
  }
});

// ------------------------------------------------------------------ Upload e editor

test('upload: rejeita arquivo inválido e o editor processa corte e exportação reais (ffmpeg)', async () => {
  const base = server.baseUrl;
  const { token } = await register(base, 'editor-user@visionai.test');

  // Arquivo malicioso/inválido deve ser recusado.
  const badForm = new FormData();
  badForm.append('file', new Blob([Buffer.from('MZ-executavel-falso')], { type: 'application/x-msdownload' }), 'malware.exe');
  const bad = await call(base, '/api/uploads', { method: 'POST', token, body: badForm });
  assert.ok([400, 415, 422].includes(bad.status), `upload inválido deveria ser recusado: ${bad.status} ${bad.text}`);

  // Upload real do vídeo de amostra (7s, 320x180, MP4).
  const form = new FormData();
  form.append('file', new Blob([fs.readFileSync(SAMPLE_VIDEO)], { type: 'video/mp4' }), 'amostra.mp4');
  const up = await call(base, '/api/uploads', { method: 'POST', token, body: form });
  assert.equal(up.status, 201, `upload válido falhou: ${up.status} ${up.text}`);
  const asset = up.json.asset;
  assert.ok(asset.id);
  assert.ok(asset.durationSec > 6 && asset.durationSec < 8.5, `duração do upload deve ser detectada (obtido ${asset.durationSec})`);

  const capsRes = await call(base, '/api/editor/capabilities', { token });
  assert.equal(capsRes.status, 200);
  const caps = capsRes.json.capabilities;
  assert.equal(caps.ffmpeg, true, 'o servidor de verificação precisa de ffmpeg instalado');

  const clips = [{ assetId: asset.id, trimStart: 0, trimEnd: 2 }];
  const texts = caps.textOverlay ? [{ text: 'VISIONAI', start: 0, end: 1.5, position: 'center' }] : [];
  const render = await call(base, '/api/editor/render', { method: 'POST', token, body: { clips, texts, transition: 'none', resolution: '720p' } });
  assert.equal(render.status, 201, `render falhou: ${render.status} ${render.text}`);
  assert.ok(render.json.render.url, 'render deve devolver a URL assinada do arquivo exportado');

  const fileRes = await fetch(render.json.render.url);
  assert.equal(fileRes.status, 200);
  const exported = path.join(TMP, 'export.mp4');
  fs.writeFileSync(exported, Buffer.from(await fileRes.arrayBuffer()));
  assert.ok(fs.statSync(exported).size > 1000, 'arquivo exportado precisa ter conteúdo real');

  const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', exported], { encoding: 'utf8' });
  const dur = Number(String(probe.stdout).trim());
  assert.ok(Math.abs(dur - 2) < 0.6, `corte de 2s deveria resultar em ~2s (obtido ${dur}s)`);
});

// ------------------------------------------------------------------ Pagamentos

test('pagamentos: sem credenciais do gateway não há cobrança fictícia e webhook exige assinatura válida', async () => {
  const base = server.baseUrl;
  const { token } = await register(base, 'billing-user@visionai.test');

  const pix = await call(base, '/api/billing/pix', { method: 'POST', token, body: { planId: 'start' } });
  assert.equal(pix.status, 503, `sem gateway configurado não pode criar cobrança: ${pix.status} ${pix.text}`);
  assert.equal(pix.json.code, 'gateway_unconfigured');

  const sub = await call(base, '/api/billing/subscribe', { method: 'POST', token, body: { planId: 'premium' } });
  assert.equal(sub.status, 503);
  assert.equal(sub.json.code, 'gateway_unconfigured');

  // A conta continua no plano gratuito após tentativas de assinatura sem confirmação real.
  const me = await call(base, '/api/auth/me', { token });
  assert.equal(me.json.user.planId, 'free');

  const noSig = await call(base, '/api/payments/webhook', { method: 'POST', body: { action: 'payment.updated', data: { id: '123' } } });
  assert.equal(noSig.status, 401, 'webhook sem assinatura deve ser recusado');
  const badSig = await call(base, '/api/payments/webhook', {
    method: 'POST',
    headers: { 'x-signature': 'ts=1700000000,v1=assinatura-falsa', 'x-request-id': 'req-1' },
    body: { action: 'payment.updated', data: { id: '123' } },
  });
  assert.equal(badSig.status, 401);

  const payments = await call(base, '/api/billing/payments', { token });
  assert.equal(payments.status, 200);
  assert.equal((payments.json.payments || []).length, 0, 'nenhum pagamento deve ser registrado sem gateway');
});

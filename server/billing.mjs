// Pagamentos e assinaturas — gateway Mercado Pago (mercado brasileiro: Pix e cartão/assinatura recorrente).
// Toda confirmação de pagamento acontece exclusivamente via webhook assinado e validado no servidor.
import crypto from 'node:crypto';
import { get, all, run, tx, uid, nowIso } from './db.mjs';
import { getPlan, formatBrl } from './plans.mjs';
import { grantMonthlyCycle, cancelSubscription, listTransactions, walletSummary } from './credits.mjs';
import { publicBaseUrl } from './media.mjs';
import { logAdminAction } from './auth.mjs';

const MP_API = 'https://api.mercadopago.com';

export class BillingError extends Error {
  constructor(status, message, code = null) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function billingStatus() {
  const token = !!process.env.MERCADOPAGO_ACCESS_TOKEN;
  const webhook = !!process.env.MERCADOPAGO_WEBHOOK_SECRET;
  return {
    provider: 'mercadopago',
    name: 'Mercado Pago',
    configured: token,
    webhookConfigured: webhook,
    available: token && webhook,
    requiredEnv: ['MERCADOPAGO_ACCESS_TOKEN', 'MERCADOPAGO_WEBHOOK_SECRET'],
    methods: ['Pix', 'Cartão de crédito (assinatura recorrente)'],
  };
}

async function mpFetch(path, { method = 'GET', body, idempotencyKey } = {}) {
  const token = process.env.MERCADOPAGO_ACCESS_TOKEN;
  if (!token) {
    throw new BillingError(503, 'Pagamentos indisponíveis: configure MERCADOPAGO_ACCESS_TOKEN no ambiente do servidor.', 'gateway_unconfigured');
  }
  const res = await fetch(`${MP_API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(idempotencyKey ? { 'X-Idempotency-Key': idempotencyKey } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const message = json?.message || json?.error || text?.slice(0, 200) || `HTTP ${res.status}`;
    throw new BillingError(res.status >= 500 ? 502 : 400, `Gateway de pagamento retornou erro: ${message}`, 'gateway_error');
  }
  return json;
}

/** Compra única via Pix (libera 30 dias do plano). */
export async function createPixPayment(req, user, planId) {
  const plan = getPlan(planId);
  if (!plan || plan.price <= 0 || planId === 'free') {
    throw new BillingError(400, 'O plano gratuito não requer pagamento.');
  }
  const baseUrl = publicBaseUrl(req);
  const paymentId = uid('pay_');
  const ts = nowIso();
  const json = await mpFetch('/v1/payments', {
    method: 'POST',
    idempotencyKey: paymentId,
    body: {
      transaction_amount: Number(plan.price.toFixed(2)),
      description: `VisionAI ${plan.name} — 30 dias`,
      payment_method_id: 'pix',
      payer: { email: user.email, first_name: String(user.display_name || '').split(' ')[0] || undefined },
      external_reference: paymentId,
      notification_url: `${baseUrl}/api/payments/webhook`,
    },
  });
  const td = json?.point_of_interaction?.transaction_data || {};
  run(
    `INSERT INTO payments (id, user_id, plan_id, gateway, gateway_payment_id, amount, currency, status, method, external_reference, qr_code, qr_code_base64, payload_json, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      paymentId, user.id, planId, 'mercadopago', json?.id ? String(json.id) : null, plan.price, 'BRL', json?.status || 'pending', 'pix',
      paymentId, td.qr_code || null, td.qr_code_base64 || null,
      JSON.stringify({ id: json?.id, status: json?.status, date_of_expiration: json?.date_of_expiration || null }), ts, ts,
    ],
  );
  return {
    paymentId,
    gatewayPaymentId: json?.id ? String(json.id) : null,
    status: json?.status || 'pending',
    amount: plan.price,
    amountLabel: formatBrl(plan.price),
    qrCode: td.qr_code || null,
    qrCodeBase64: td.qr_code_base64 || null,
    ticketUrl: td.ticket_url || null,
    expiresAt: json?.date_of_expiration || null,
    notice: 'A liberação do plano ocorre automaticamente quando o gateway confirmar o pagamento (webhook validado).',
  };
}

/** Assinatura recorrente mensal (cartão de crédito) — o pagador autoriza no ambiente do gateway. */
export async function createSubscriptionCheckout(req, user, planId) {
  const plan = getPlan(planId);
  if (!plan || plan.price <= 0 || planId === 'free') {
    throw new BillingError(400, 'O plano gratuito não requer pagamento.');
  }
  const baseUrl = publicBaseUrl(req);
  const paymentId = uid('pay_');
  const ts = nowIso();
  const json = await mpFetch('/preapproval', {
    method: 'POST',
    idempotencyKey: paymentId,
    body: {
      reason: `VisionAI ${plan.name} — assinatura mensal`,
      external_reference: paymentId,
      payer_email: user.email,
      back_url: `${baseUrl}/planos`,
      status: 'pending',
      auto_recurring: {
        frequency: 1,
        frequency_type: 'months',
        transaction_amount: Number(plan.price.toFixed(2)),
        currency_id: 'BRL',
      },
    },
  });
  const gatewayId = json?.id ? String(json.id) : null;
  const subId = uid('sub_');
  run(
    `INSERT INTO payments (id, user_id, plan_id, gateway, gateway_payment_id, amount, currency, status, method, external_reference, payload_json, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [paymentId, user.id, planId, 'mercadopago', gatewayId, plan.price, 'BRL', 'pending', 'subscription', paymentId, JSON.stringify({ init_point: json?.init_point || null, status: json?.status || 'pending' }), ts, ts],
  );
  run(
    `INSERT INTO subscriptions (id, user_id, plan_id, status, gateway, gateway_subscription_id, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?)`,
    [subId, user.id, planId, 'pending', 'mercadopago', gatewayId, ts, ts],
  );
  return {
    paymentId,
    gatewaySubscriptionId: gatewayId,
    initPoint: json?.init_point || null,
    status: json?.status || 'pending',
    amount: plan.price,
    amountLabel: formatBrl(plan.price),
    notice: 'A assinatura só é ativada após a autorização e confirmação enviadas pelo Mercado Pago via webhook assinado.',
  };
}

/** Ativa/renova a assinatura no banco: plano do perfil + créditos mensais do ciclo. */
export function activateSubscription({ userId, planId, gateway, gatewaySubscriptionId = null, paymentRef, periodStart, periodEnd, subscriptionId = null }) {
  const ts = nowIso();
  const startIso = new Date(periodStart).toISOString();
  const endIso = new Date(periodEnd).toISOString();
  return tx(() => {
    let sub = subscriptionId ? get('SELECT * FROM subscriptions WHERE id = ?', [subscriptionId]) : null;
    if (!sub && gatewaySubscriptionId) {
      sub = get('SELECT * FROM subscriptions WHERE gateway = ? AND gateway_subscription_id = ?', [gateway, gatewaySubscriptionId]);
    }
    if (!sub) {
      const id = uid('sub_');
      run(
        `INSERT INTO subscriptions (id, user_id, plan_id, status, gateway, gateway_subscription_id, current_period_start, current_period_end, cancel_at_period_end, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        [id, userId, planId, 'active', gateway, gatewaySubscriptionId, startIso, endIso, 0, ts, ts],
      );
      sub = get('SELECT * FROM subscriptions WHERE id = ?', [id]);
    } else {
      run(
        `UPDATE subscriptions SET plan_id = ?, status = 'active', gateway = ?, gateway_subscription_id = COALESCE(?, gateway_subscription_id),
           current_period_start = ?, current_period_end = ?, cancel_at_period_end = 0, updated_at = ? WHERE id = ?`,
        [planId, gateway, gatewaySubscriptionId, startIso, endIso, ts, sub.id],
      );
    }
    run(`UPDATE subscriptions SET status = 'canceled', updated_at = ? WHERE user_id = ? AND id <> ? AND status IN ('active', 'pending')`, [ts, userId, sub.id]);
    run(`UPDATE profiles SET plan_id = ?, updated_at = ? WHERE id = ?`, [planId, ts, userId]);
    const grant = grantMonthlyCycle(userId, planId, periodStart, periodEnd, paymentRef);
    logAdminAction(null, 'assinatura_ativada', userId, {
      planId, gateway, gatewaySubscriptionId, paymentRef, credits: grant.credits, granted: grant.granted, periodEnd: endIso,
    });
    return { subscriptionId: sub.id, ...grant };
  });
}

export function cancelUserSubscription(userId, gatewayCancel = true) {
  const sub = get(`SELECT * FROM subscriptions WHERE user_id = ? AND status = 'active' ORDER BY updated_at DESC LIMIT 1`, [userId]);
  if (!sub) throw new BillingError(404, 'Você não possui assinatura ativa.');
  if (gatewayCancel && sub.gateway === 'mercadopago' && sub.gateway_subscription_id && process.env.MERCADOPAGO_ACCESS_TOKEN) {
    // Cancela a recorrência no gateway (impede novas cobranças) mantendo o acesso até o fim do período pago.
    return mpFetch(`/preapproval/${encodeURIComponent(sub.gateway_subscription_id)}`, {
      method: 'PUT',
      body: { status: 'cancelled' },
    }).then(() => {
      const updated = cancelSubscription(sub.id, true);
      logAdminAction(userId, 'assinatura_cancelada', userId, { subscriptionId: sub.id, atPeriodEnd: true });
      return updated;
    });
  }
  const updated = cancelSubscription(sub.id, gatewayCancel ? true : false);
  logAdminAction(userId, 'assinatura_cancelada', userId, { subscriptionId: sub.id, atPeriodEnd: gatewayCancel });
  return updated;
}

// ---------------- Webhook assinado (x-signature) ----------------
export function verifyMercadoPagoSignature({ headers, dataId }) {
  const secret = process.env.MERCADOPAGO_WEBHOOK_SECRET;
  if (!secret) {
    throw new BillingError(503, 'Webhook não configurado: MERCADOPAGO_WEBHOOK_SECRET ausente no ambiente do servidor.', 'webhook_unconfigured');
  }
  const signature = String(headers['x-signature'] || '');
  const requestId = String(headers['x-request-id'] || '');
  const parts = {};
  for (const piece of signature.split(',')) {
    const [k, ...rest] = piece.trim().split('=');
    if (k) parts[k] = rest.join('=');
  }
  const ts = parts.ts;
  const v1 = parts.v1;
  if (!ts || !v1 || !dataId) {
    throw new BillingError(401, 'Assinatura do webhook ausente ou inválida.', 'invalid_signature');
  }
  const manifest = `id:${dataId};request-id:${requestId};ts:${ts};`;
  const expected = crypto.createHmac('sha256', secret).update(manifest).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(v1).toLowerCase(), 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new BillingError(401, 'Assinatura do webhook inválida.', 'invalid_signature');
  }
  return { ts, requestId };
}

async function handlePaymentNotification(gatewayPaymentId) {
  const payment = await mpFetch(`/v1/payments/${encodeURIComponent(gatewayPaymentId)}`);
  const mpStatus = String(payment?.status || '');
  const row =
    get(`SELECT * FROM payments WHERE gateway = 'mercadopago' AND gateway_payment_id = ?`, [String(payment.id)]) ||
    get(`SELECT * FROM payments WHERE id = ?`, [String(payment.external_reference || '')]);
  if (!row) return { processed: false, reason: 'payment_not_found' };

  const statusMap = {
    approved: 'approved', rejected: 'rejected', cancelled: 'cancelled', refunded: 'refunded',
    charged_back: 'refunded', pending: 'pending', in_process: 'pending', authorized: 'pending',
  };
  const mapped = statusMap[mpStatus] || mpStatus;
  const ts = nowIso();
  if (row.status === 'approved' && mapped === 'approved') {
    return { processed: true, duplicatePayment: true };
  }
  run(
    `UPDATE payments SET status = ?, paid_at = CASE WHEN ? = 'approved' THEN ? ELSE paid_at END, payload_json = ?, updated_at = ? WHERE id = ?`,
    [mapped, mapped, ts, JSON.stringify({ id: payment.id, status: mpStatus, method: payment.payment_method_id, type: payment.payment_type_id }), ts, row.id],
  );
  if (mapped === 'approved') {
    const periodStart = new Date();
    const periodEnd = new Date(periodStart.getTime() + 30 * 24 * 3600 * 1000);
    activateSubscription({
      userId: row.user_id,
      planId: row.plan_id,
      gateway: 'mercadopago',
      gatewaySubscriptionId: row.method === 'subscription' ? row.gateway_payment_id : null,
      paymentRef: `mp-payment:${payment.id}`,
      periodStart,
      periodEnd,
      subscriptionId: null,
    });
    return { processed: true, activated: true };
  }
  return { processed: true, activated: false };
}

async function handlePreapproval(preapprovalId) {
  const pre = await mpFetch(`/preapproval/${encodeURIComponent(preapprovalId)}`);
  const gatewayId = String(pre?.id || preapprovalId);
  const sub = get(`SELECT * FROM subscriptions WHERE gateway = 'mercadopago' AND gateway_subscription_id = ?`, [gatewayId]);
  if (!sub) return { processed: false, reason: 'subscription_not_found' };
  const status = String(pre?.status || '');
  const ts = nowIso();
  if (status === 'authorized') {
    const periodStart = new Date();
    const nextPayment = pre?.next_payment_date ? new Date(pre.next_payment_date) : null;
    const fallbackEnd = new Date(periodStart.getTime() + 30 * 24 * 3600 * 1000);
    const periodEnd = nextPayment && nextPayment.getTime() > periodStart.getTime() ? nextPayment : fallbackEnd;
    run(
      `UPDATE payments SET status = 'approved', paid_at = COALESCE(paid_at, ?), updated_at = ? WHERE gateway = 'mercadopago' AND gateway_payment_id = ?`,
      [ts, ts, gatewayId],
    );
    activateSubscription({
      userId: sub.user_id,
      planId: sub.plan_id,
      gateway: 'mercadopago',
      gatewaySubscriptionId: gatewayId,
      paymentRef: `mp-preapproval:${gatewayId}:${periodStart.toISOString().slice(0, 10)}`,
      periodStart,
      periodEnd,
      subscriptionId: sub.id,
    });
    return { processed: true, activated: true };
  }
  if (status === 'cancelled' || status === 'paused') {
    cancelSubscription(sub.id, status === 'paused');
    run(
      `UPDATE payments SET status = ?, updated_at = ? WHERE gateway = 'mercadopago' AND gateway_payment_id = ?`,
      [status === 'paused' ? 'pending' : 'cancelled', ts, gatewayId],
    );
    logAdminAction(null, 'assinatura_status_gateway', sub.user_id, { status, gatewaySubscriptionId: gatewayId });
    return { processed: true, canceled: status === 'cancelled' };
  }
  return { processed: true };
}

async function handleAuthorizedPayment(authorizedId) {
  const pay = await mpFetch(`/authorized_payments/${encodeURIComponent(authorizedId)}`);
  const status = String(pay?.status || '');
  const preId = String(pay?.preapproval_id || '');
  const sub = get(`SELECT * FROM subscriptions WHERE gateway = 'mercadopago' AND gateway_subscription_id = ?`, [preId]);
  if (!sub) return { processed: false, reason: 'subscription_not_found' };
  if (status === 'approved' || status === 'processed') {
    const reference = `${sub.plan_id}:mp-authorized:${pay.id}`;
    const already = get(`SELECT id FROM credit_transactions WHERE type = 'credito_mensal' AND reference = ?`, [reference]);
    if (already) return { processed: true, duplicateRenewal: true };
    const prevEnd = sub.current_period_end ? new Date(sub.current_period_end) : new Date();
    const start = new Date(Math.max(Date.now(), prevEnd.getTime()));
    const end = new Date(start.getTime() + 30 * 24 * 3600 * 1000);
    activateSubscription({
      userId: sub.user_id,
      planId: sub.plan_id,
      gateway: 'mercadopago',
      gatewaySubscriptionId: preId,
      paymentRef: `mp-authorized:${pay.id}`,
      periodStart: start,
      periodEnd: end,
      subscriptionId: sub.id,
    });
    return { processed: true, renewed: true };
  }
  logAdminAction(null, 'cobranca_recorrente_status', sub.user_id, { status, authorizedPaymentId: pay?.id });
  return { processed: true };
}

/** Ponto de entrada do webhook. Retorna o resultado do processamento; lança BillingError em falhas. */
export async function handleMercadoPagoWebhook(req) {
  const body = req.body || {};
  const dataId = String(body?.data?.id || req.query['data.id'] || req.query.id || '');
  const topic = String(body?.type || body?.topic || req.query.type || req.query.topic || '');
  verifyMercadoPagoSignature({ headers: req.headers, dataId });

  const eventId = `mp:${topic}:${dataId}:${body?.action || ''}`;
  const existing = get('SELECT id FROM webhook_events WHERE id = ?', [eventId]);
  if (existing) {
    return { received: true, duplicate: true };
  }
  run(
    `INSERT INTO webhook_events (id, gateway, topic, received_at, payload_json, processed) VALUES (?,?,?,?,?,?)`,
    [eventId, 'mercadopago', topic, nowIso(), JSON.stringify({ type: body?.type || null, action: body?.action || null, data: body?.data || null }), 0],
  );

  let result = { processed: false, reason: 'topic_ignored' };
  try {
    if (topic === 'payment') {
      result = await handlePaymentNotification(dataId);
    } else if (topic === 'subscription_preapproval' || topic === 'preapproval' || topic === 'plan') {
      result = await handlePreapproval(dataId);
    } else if (topic === 'subscription_authorized_payment' || topic === 'authorized_payment' || topic === 'invoice') {
      result = await handleAuthorizedPayment(dataId);
    }
    run('UPDATE webhook_events SET processed = 1 WHERE id = ?', [eventId]);
  } catch (err) {
    // O evento fica registrado sem process, mas o gateway não recebe 200 → reenvia. Como o ID é único,
    // uma nova tentativa precisa reprocessar: removemos o registro para permitir o reprocessamento.
    run('DELETE FROM webhook_events WHERE id = ?', [eventId]);
    throw err;
  }
  return { received: true, ...result };
}

export function listUserPayments(userId) {
  return all('SELECT id, plan_id, amount, currency, status, method, created_at, paid_at, gateway, external_reference FROM payments WHERE user_id = ? ORDER BY created_at DESC LIMIT 50', [userId]);
}

export { walletSummary, listTransactions };

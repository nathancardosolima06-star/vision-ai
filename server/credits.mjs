// Motor de créditos da VisionAI.
// Três saldos separados: diário (75/dia, não acumula), mensal (plano, expira no ciclo)
// e administrativo especial (infinito, nunca desconta).
import { get, all, run, tx, uid, nowIso } from './db.mjs';
import { getPlan, creditsForDuration, effectiveLimits } from './plans.mjs';
import { isSpecialAccount } from './auth.mjs';

export function todayInSaoPaulo(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function ensureWallet(userId) {
  let wallet = get('SELECT * FROM credit_wallets WHERE user_id = ?', [userId]);
  if (!wallet) {
    run(
      `INSERT INTO credit_wallets (user_id, daily_balance, daily_last_renewal, monthly_balance, monthly_expires_at, reserved, updated_at)
       VALUES (?, 0, NULL, 0, NULL, 0, ?)`,
      [userId, nowIso()],
    );
    wallet = get('SELECT * FROM credit_wallets WHERE user_id = ?', [userId]);
  }
  return wallet;
}

function activeSubscription(userId) {
  return get(
    `SELECT * FROM subscriptions WHERE user_id = ? AND status = 'active' ORDER BY updated_at DESC LIMIT 1`,
    [userId],
  );
}

/** Plano efetivo do usuário: Assinatura ativa tem prioridade; senão aplica plano gratuito com período de teste. */
export function resolvePlanState(user) {
  const sub = activeSubscription(user.id);
  const now = Date.now();
  if (sub && sub.plan_id !== 'free') {
    const periodValid = !sub.current_period_end || new Date(sub.current_period_end).getTime() > now;
    if (periodValid) {
      return { planId: sub.plan_id, plan: getPlan(sub.plan_id), source: 'subscription', subscription: sub, trialActive: false };
    }
  }
  const trialEnds = user.trial_ends_at ? new Date(user.trial_ends_at).getTime() : 0;
  const trialActive = trialEnds > now;
  const plan = getPlan('free');
  return { planId: 'free', plan, source: 'trial', subscription: null, trialActive };
}

/**
 * Sincroniza a carteira: renova os 75 créditos diários uma vez por dia (calendário America/Sao_Paulo)
 * sem acumular, e expira o saldo mensal vencido. Idempotente por dia (não duplica em reload).
 */
export function syncWallet(user) {
  const wallet = ensureWallet(user.id);
  const special = isSpecialAccount(user);
  if (special) return { ...wallet, special: true };
  const state = resolvePlanState(user);
  const today = todayInSaoPaulo();
  const ts = nowIso();

  tx(() => {
    // Expiração do saldo mensal
    if (wallet.monthly_expires_at && new Date(wallet.monthly_expires_at).getTime() <= Date.now() && wallet.monthly_balance > 0) {
      insertTx(user.id, {
        type: 'expiracao_mensal',
        bucket: 'monthly',
        amount: -wallet.monthly_balance,
        description: 'Créditos mensais expirados ao final do ciclo',
        reference: `expire:${wallet.monthly_expires_at}`,
        daily: wallet.daily_balance,
        monthly: 0,
      });
      run('UPDATE credit_wallets SET monthly_balance = 0, updated_at = ? WHERE user_id = ?', [ts, user.id]);
      wallet.monthly_balance = 0;
    }

    // Renovação diária
    if (wallet.daily_last_renewal !== today) {
      const grant = state.plan.dailyCredits || 0;
      const eligible = state.planId !== 'free' ? true : state.trialActive;
      const newGrant = eligible ? grant : 0;
      const expired = wallet.daily_balance;
      if (expired > 0) {
        insertTx(user.id, {
          type: 'expiracao_diaria',
          bucket: 'daily',
          amount: -expired,
          description: 'Créditos diários não utilizados expiraram na renovação diária',
          reference: `daily:${wallet.daily_last_renewal}`,
          daily: 0,
          monthly: wallet.monthly_balance,
        });
      }
      if (newGrant > 0) {
        insertTx(user.id, {
          type: 'renovacao_diaria',
          bucket: 'daily',
          amount: newGrant,
          description: 'Créditos diários renovados',
          reference: `daily:${today}`,
          daily: newGrant,
          monthly: wallet.monthly_balance,
        });
      }
      run(
        'UPDATE credit_wallets SET daily_balance = ?, daily_last_renewal = ?, updated_at = ? WHERE user_id = ?',
        [newGrant, today, ts, user.id],
      );
      wallet.daily_balance = newGrant;
      wallet.daily_last_renewal = today;
    }
  });

  return { ...wallet, special: false };
}

function insertTx(userId, { type, bucket, amount, description, jobId = null, reference = null, daily = null, monthly = null, meta = null }) {
  try {
    run(
      `INSERT INTO credit_transactions (id, user_id, type, bucket, amount, job_id, reference, balance_daily_after, balance_monthly_after, description, meta_json, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      [uid('tx_'), userId, type, bucket, amount, jobId, reference, daily, monthly, description || null, meta ? JSON.stringify(meta) : null, nowIso()],
    );
    return true;
  } catch (err) {
    // Índices únicos (job_id+tipo e tipo+referência) impedem cobrança/renovação duplicada.
    if (String(err && err.message).includes('UNIQUE')) return false;
    throw err;
  }
}

/** Saldo consolidado para exibição (nunca confia em valores do cliente). */
export function walletSummary(user) {
  const special = isSpecialAccount(user);
  const state = resolvePlanState(user);
  if (special) {
    return {
      unlimited: true,
      daily: 0,
      monthly: 0,
      available: null,
      totalAvailable: 'Ilimitado',
      dailyCredits: 0,
      monthlyCredits: 0,
      planId: 'special',
      planName: 'Conta administrativa especial',
      planLimits: effectiveLimits(user.plan_id, true),
      trialActive: false,
      trialEndsAt: null,
      trialDaysLeft: null,
      monthlyExpiresAt: null,
      today: todayInSaoPaulo(),
      special: true,
    };
  }
  const wallet = syncWallet(user);
  const trialDaysLeft = state.trialActive
    ? Math.max(0, Math.ceil((new Date(user.trial_ends_at).getTime() - Date.now()) / 86400000))
    : 0;
  return {
    unlimited: false,
    daily: wallet.daily_balance,
    monthly: wallet.monthly_balance,
    available: wallet.daily_balance + wallet.monthly_balance,
    totalAvailable: wallet.daily_balance + wallet.monthly_balance,
    dailyCredits: state.plan.dailyCredits,
    monthlyCredits: state.plan.monthlyCredits,
    planId: state.planId,
    planName: state.plan.name,
    planLimits: effectiveLimits(state.planId, false),
    trialActive: state.trialActive,
    trialEndsAt: user.trial_ends_at,
    trialDaysLeft,
    monthlyExpiresAt: wallet.monthly_expires_at,
    subscription: state.subscription
      ? {
          id: state.subscription.id,
          planId: state.subscription.plan_id,
          status: state.subscription.status,
          currentPeriodEnd: state.subscription.current_period_end,
          gateway: state.subscription.gateway,
          cancelAtPeriodEnd: !!state.subscription.cancel_at_period_end,
        }
      : null,
    today: todayInSaoPaulo(),
    special: false,
  };
}

/** Custo da geração considerando o plano efetivo (conta especial = 0). */
export function computeGenerationCost(user, durationSec) {
  const special = isSpecialAccount(user);
  if (special) return { credits: 0, creditsPer5s: 0, blocks: 0, unlimited: true };
  const state = resolvePlanState(user);
  const blocks = Math.ceil(Math.max(0, Number(durationSec) || 0) / 5);
  return {
    credits: creditsForDuration(durationSec, state.plan.creditsPer5s),
    creditsPer5s: state.plan.creditsPer5s,
    blocks,
    unlimited: false,
    planId: state.planId,
  };
}

export class CreditError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.code = 'INSUFFICIENT_CREDITS';
    this.details = details;
  }
}

/**
 * Reserva créditos para uma tarefa: usa primeiro os diários, depois os mensais.
 * Nunca permite saldo negativo e nunca cobra duas vezes a mesma tarefa.
 */
export function reserveCredits(user, { amount, jobId, description }) {
  const special = isSpecialAccount(user);
  if (special || amount <= 0) {
    return { reserved: true, amount: 0, dailyUsed: 0, monthlyUsed: 0, unlimited: special };
  }
  return tx(() => {
    const wallet = syncWallet(user);
    const daily = wallet.daily_balance;
    const monthly = wallet.monthly_balance;
    const available = daily + monthly;
    if (available < amount) {
      throw new CreditError(
        `Créditos insuficientes: são necessários ${amount} créditos e você tem ${available} disponíveis (diário: ${daily}, mensal: ${monthly}).`,
        { required: amount, available, daily, monthly },
      );
    }
    const dailyUsed = Math.min(daily, amount);
    const monthlyUsed = amount - dailyUsed;
    run(
      'UPDATE credit_wallets SET daily_balance = ?, monthly_balance = ?, reserved = reserved + ?, updated_at = ? WHERE user_id = ?',
      [daily - dailyUsed, monthly - monthlyUsed, amount, nowIso(), user.id],
    );
    insertTx(user.id, {
      type: 'reserva',
      bucket: dailyUsed > 0 && monthlyUsed === 0 ? 'daily' : dailyUsed === 0 ? 'monthly' : 'daily+monthly',
      amount: -amount,
      jobId,
      description: description || 'Reserva de créditos para geração',
      daily: daily - dailyUsed,
      monthly: monthly - monthlyUsed,
      meta: { dailyUsed, monthlyUsed, day: wallet.daily_last_renewal },
    });
    return { reserved: true, amount, dailyUsed, monthlyUsed, unlimited: false };
  });
}

/** Confirma a cobrança da reserva (idempotente por job). */
export function confirmCharge(user, jobId) {
  if (isSpecialAccount(user)) return { confirmed: true, unlimited: true };
  return tx(() => {
    const reservation = get(`SELECT * FROM credit_transactions WHERE job_id = ? AND type = 'reserva'`, [jobId]);
    if (!reservation) return { confirmed: false, reason: 'sem_reserva' };
    const wallet = ensureWallet(user.id);
    const inserted = insertTx(user.id, {
      type: 'cobranca',
      bucket: reservation.bucket,
      amount: 0,
      jobId,
      description: 'Cobrança confirmada após geração concluída',
      daily: wallet.daily_balance,
      monthly: wallet.monthly_balance,
      meta: { reserved: -reservation.amount },
    });
    run('UPDATE credit_wallets SET reserved = MAX(0, reserved - ?), updated_at = ? WHERE user_id = ?', [-reservation.amount, nowIso(), user.id]);
    return { confirmed: inserted, alreadyConfirmed: !inserted };
  });
}

/** Estorna a reserva quando a geração falha (idempotente por job). */
export function refundReservation(user, jobId, reason) {
  if (isSpecialAccount(user)) return { refunded: true, unlimited: true, amount: 0 };
  return tx(() => {
    const reservation = get(`SELECT * FROM credit_transactions WHERE job_id = ? AND type = 'reserva'`, [jobId]);
    if (!reservation) return { refunded: false, reason: 'sem_reserva' };
    const already = get(`SELECT id FROM credit_transactions WHERE job_id = ? AND type = 'estorno'`, [jobId]);
    if (already) return { refunded: true, alreadyRefunded: true, amount: 0 };
    let meta = {};
    try {
      meta = reservation.meta_json ? JSON.parse(reservation.meta_json) : {};
    } catch {
      meta = {};
    }
    const dailyUsed = meta.dailyUsed ?? -reservation.amount;
    const monthlyUsed = meta.monthlyUsed ?? 0;
    const wallet = syncWallet(user);
    const sameDay = wallet.daily_last_renewal === meta.day;
    let dailyRestore = dailyUsed;
    let monthlyRestore = monthlyUsed;
    if (!sameDay && dailyUsed > 0) {
      // Créditos diários já expiraram na renovação: devolve ao saldo mensal se o ciclo estiver válido.
      const monthlyValid = wallet.monthly_expires_at && new Date(wallet.monthly_expires_at).getTime() > Date.now();
      if (monthlyValid) {
        monthlyRestore += dailyUsed;
        dailyRestore = 0;
      }
    }
    run(
      'UPDATE credit_wallets SET daily_balance = ?, monthly_balance = ?, reserved = MAX(0, reserved - ?), updated_at = ? WHERE user_id = ?',
      [wallet.daily_balance + dailyRestore, wallet.monthly_balance + monthlyRestore, -reservation.amount, nowIso(), user.id],
    );
    insertTx(user.id, {
      type: 'estorno',
      bucket: dailyRestore > 0 && monthlyRestore === 0 ? 'daily' : dailyRestore === 0 ? 'monthly' : 'daily+monthly',
      amount: dailyRestore + monthlyRestore,
      jobId,
      description: reason ? `Estorno: ${reason}` : 'Estorno de créditos',
      daily: wallet.daily_balance + dailyRestore,
      monthly: wallet.monthly_balance + monthlyRestore,
      meta: { dailyRestore, monthlyRestore },
    });
    return { refunded: true, amount: dailyRestore + monthlyRestore, dailyRestore, monthlyRestore };
  });
}

/** Adiciona créditos mensais do plano no ciclo (idempotente por referência de ciclo). */
export function grantMonthlyCycle(userId, planId, periodStart, periodEnd, gatewayRef) {
  const plan = getPlan(planId);
  const reference = `${planId}:${gatewayRef || new Date(periodStart).toISOString().slice(0, 10)}`;
  const wallet = ensureWallet(userId);
  const ts = nowIso();
  const inserted = tx(() => {
    const ok = insertTx(userId, {
      type: 'credito_mensal',
      bucket: 'monthly',
      amount: plan.monthlyCredits,
      reference,
      description: `Créditos mensais do plano ${plan.name}`,
      daily: wallet.daily_balance,
      monthly: plan.monthlyCredits,
    });
    if (!ok) return false;
    run('UPDATE credit_wallets SET monthly_balance = ?, monthly_expires_at = ?, updated_at = ? WHERE user_id = ?', [
      plan.monthlyCredits,
      new Date(periodEnd).toISOString(),
      ts,
      userId,
    ]);
    return true;
  });
  return { granted: inserted, credits: plan.monthlyCredits, reference };
}

/** Ajuste manual feito pelo painel administrativo (sempre registrado em log). */
export function adminAdjustCredits(userId, amount, bucket, note, actorId) {
  const wallet = ensureWallet(userId);
  const delta = Math.trunc(Number(amount) || 0);
  if (!delta) throw new Error('Informe um valor de créditos diferente de zero.');
  if (bucket === 'daily') {
    const next = wallet.daily_balance + delta;
    if (next < 0) throw new Error('O ajuste deixaria o saldo diário negativo.');
    run('UPDATE credit_wallets SET daily_balance = ?, updated_at = ? WHERE user_id = ?', [next, nowIso(), userId]);
    insertTx(userId, { type: 'ajuste_admin', bucket: 'daily', amount: delta, description: note || `Ajuste administrativo (${actorId})`, daily: next, monthly: wallet.monthly_balance });
    return { daily: next, monthly: wallet.monthly_balance };
  }
  const next = wallet.monthly_balance + delta;
  if (next < 0) throw new Error('O ajuste deixaria o saldo mensal negativo.');
  run('UPDATE credit_wallets SET monthly_balance = ?, updated_at = ? WHERE user_id = ?', [next, nowIso(), userId]);
  insertTx(userId, { type: 'ajuste_admin', bucket: 'monthly', amount: delta, description: note || `Ajuste administrativo (${actorId})`, daily: wallet.daily_balance, monthly: next });
  return { daily: wallet.daily_balance, monthly: next };
}

export function listTransactions(userId, limit = 50) {
  return all('SELECT * FROM credit_transactions WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?', [userId, limit]);
}

export function activeSub(userId) {
  return get(`SELECT * FROM subscriptions WHERE user_id = ? AND status = 'active' LIMIT 1`, [userId]);
}

export function cancelSubscription(subscriptionId, atPeriodEnd = false) {
  const sub = get('SELECT * FROM subscriptions WHERE id = ?', [subscriptionId]);
  if (!sub) return null;
  const ts = nowIso();
  if (atPeriodEnd) {
    run(`UPDATE subscriptions SET cancel_at_period_end = 1, updated_at = ? WHERE id = ?`, [ts, subscriptionId]);
  } else {
    run(`UPDATE subscriptions SET status = 'canceled', updated_at = ? WHERE id = ?`, [ts, subscriptionId]);
  }
  return get('SELECT * FROM subscriptions WHERE id = ?', [subscriptionId]);
}

export { activeSubscription };

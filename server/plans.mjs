// PLANOS E LIMITES DA VISIONAI — todos os limites ficam centralizados no backend.

export const PLAN_ORDER = ['free', 'start', 'standart', 'premium'];

export const PLANS = {
  free: {
    id: 'free',
    name: 'Teste Grátis',
    price: 0,
    monthlyCredits: 0,
    dailyCredits: 75,
    trialDays: 10,
    maxResolution: '720p',
    maxDurationSec: 30,
    maxUploadDurationSec: 30,
    creditsPer5s: 5,
    features: [
      '10 dias de utilização gratuita',
      '75 créditos diários (não acumulam)',
      'Resolução máxima 720p',
      'Duração máxima de 30 segundos por vídeo',
      'Acesso aos recursos básicos',
    ],
  },
  start: {
    id: 'start',
    name: 'VISION AI START',
    price: 19.9,
    monthlyCredits: 950,
    dailyCredits: 75,
    trialDays: 0,
    maxResolution: '1080p',
    maxDurationSec: 60,
    maxUploadDurationSec: 60,
    creditsPer5s: 6,
    features: [
      '950 créditos mensais',
      '75 créditos diários adicionais (não acumulam)',
      'Resolução máxima 1080p',
      'Duração máxima de 1 minuto por vídeo',
      'Ferramentas básicas e intermediárias',
    ],
  },
  standart: {
    id: 'standart',
    name: 'VISION AI STANDART',
    price: 34.9,
    monthlyCredits: 1500,
    dailyCredits: 75,
    trialDays: 0,
    maxResolution: '2k',
    maxDurationSec: 90,
    maxUploadDurationSec: 90,
    creditsPer5s: 7,
    features: [
      '1.500 créditos mensais',
      '75 créditos diários adicionais (não acumulam)',
      'Resolução máxima 2K',
      'Duração máxima de 1 minuto e 30 segundos por vídeo',
      'Recursos avançados',
    ],
  },
  premium: {
    id: 'premium',
    name: 'VISION AI PREMIUM',
    price: 69.9,
    monthlyCredits: 3000,
    dailyCredits: 75,
    trialDays: 0,
    maxResolution: '4k',
    maxDurationSec: 180,
    maxUploadDurationSec: 180,
    creditsPer5s: 8,
    features: [
      '3.000 créditos mensais',
      '75 créditos diários adicionais (não acumulam)',
      'Resolução máxima 4K',
      'Duração máxima de 3 minutos por vídeo',
      'Recursos premium',
    ],
  },
};

export const RESOLUTION_ORDER = ['480p', '720p', '1080p', '2k', '4k'];

// Contas administrativas especiais: créditos infinitos, até 20 minutos e até 4K
// (sempre respeitando a capacidade real do modelo selecionado).
export const SPECIAL_LIMITS = {
  maxResolution: '4k',
  maxDurationSec: 1200,
  maxUploadDurationSec: 1200,
  creditsPer5s: 0,
  dailyCredits: 0,
  monthlyCredits: 0,
};

export const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024; // 1 GB

export function getPlan(planId) {
  return PLANS[planId] || PLANS.free;
}

export function resolutionRank(res) {
  const idx = RESOLUTION_ORDER.indexOf(String(res || '').toLowerCase());
  return idx < 0 ? 0 : idx;
}

/**
 * Limites efetivos de um usuário, considerando plano e conta administrativa especial.
 */
export function effectiveLimits(planId, isSpecial) {
  if (isSpecial) {
    return {
      ...SPECIAL_LIMITS,
      planId: 'special',
      planName: 'Conta administrativa especial',
      unlimitedCredits: true,
      isSpecial: true,
    };
  }
  const plan = getPlan(planId);
  return { ...plan, unlimitedCredits: false, isSpecial: false };
}

/**
 * Custo em créditos: proporcional à duração, arredondando para cima blocos de 5s.
 */
export function creditsForDuration(durationSec, creditsPer5s) {
  const blocks = Math.ceil(Math.max(0, Number(durationSec) || 0) / 5);
  return blocks * creditsPer5s;
}

export function formatBrl(value) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(value);
}

export function publicPlans(isSpecial = false) {
  return PLAN_ORDER.map((id) => {
    const p = PLANS[id];
    return {
      id: p.id,
      name: p.name,
      price: p.price,
      priceLabel: formatBrl(p.price),
      monthlyCredits: p.monthlyCredits,
      dailyCredits: p.dailyCredits,
      trialDays: p.trialDays,
      maxResolution: p.maxResolution,
      maxDurationSec: p.maxDurationSec,
      maxUploadDurationSec: p.maxUploadDurationSec,
      creditsPer5s: p.creditsPer5s,
      features: p.features,
      isCurrent: !isSpecial && false,
    };
  });
}

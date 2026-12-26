// Catálogo de controles cinematográficos e diretrizes de segurança de conteúdo.
export const CAMERA_MOVEMENTS = [
  { id: 'zoom-in', label: 'Zoom in', instruction: 'câmera com zoom in suave' },
  { id: 'zoom-out', label: 'Zoom out', instruction: 'câmera com zoom out suave' },
  { id: 'pan-horizontal', label: 'Pan horizontal', instruction: 'panorâmica horizontal contínua' },
  { id: 'pan-vertical', label: 'Pan vertical', instruction: 'panorâmica vertical contínua' },
  { id: 'travelling', label: 'Travelling', instruction: 'travelling lateral fluido' },
  { id: 'tracking', label: 'Tracking shot', instruction: 'tracking shot acompanhando o sujeito em movimento' },
  { id: 'dolly-zoom', label: 'Dolly zoom', instruction: 'dolly zoom com efeito vertigo' },
  { id: 'static', label: 'Câmera estática', instruction: 'câmera estática, plano fixo' },
  { id: 'handheld', label: 'Câmera na mão', instruction: 'câmera na mão com leve tremor orgânico' },
  { id: 'orbital', label: 'Movimento orbital', instruction: 'movimento orbital ao redor do sujeito' },
  { id: 'slow-motion', label: 'Câmera lenta', instruction: 'câmera lenta cinematográfica' },
];

export const CAMERA_ANGLES = [
  { id: 'eye-level', label: 'Eye level', instruction: 'ângulo na altura dos olhos' },
  { id: 'low-angle', label: 'Low angle', instruction: 'ângulo baixo, contrapicado' },
  { id: 'high-angle', label: 'High angle', instruction: 'ângulo alto, picado' },
  { id: 'birds-eye', label: "Bird's-eye view", instruction: 'vista aérea de pássaro' },
  { id: 'dutch-angle', label: 'Dutch angle', instruction: 'ângulo holandês inclinado' },
  { id: 'close-up', label: 'Close-up', instruction: 'close-up no rosto/detalhe principal' },
  { id: 'extreme-close-up', label: 'Extreme close-up', instruction: 'close extremo em detalhe' },
  { id: 'wide-shot', label: 'Wide shot', instruction: 'plano aberto' },
  { id: 'extreme-wide-shot', label: 'Extreme wide shot', instruction: 'plano geral extremamente aberto' },
];

export const LIGHTING = [
  { id: 'natural', label: 'Luz natural', instruction: 'iluminação natural' },
  { id: 'golden-hour', label: 'Golden hour', instruction: 'luz dourada de golden hour' },
  { id: 'cinematic', label: 'Luz cinematográfica', instruction: 'iluminação cinematográfica com key light e fill' },
  { id: 'backlight', label: 'Contraluz', instruction: 'contraluz com rim light' },
  { id: 'neon', label: 'Neon', instruction: 'iluminação neon magenta e ciano' },
  { id: 'soft', label: 'Iluminação suave', instruction: 'iluminação suave e difusa' },
  { id: 'high-contrast', label: 'Alto contraste', instruction: 'iluminação de alto contraste, chiaroscuro' },
  { id: 'volumetric', label: 'Iluminação volumétrica', instruction: 'iluminação volumétrica com raios de luz' },
];

export const SPEEDS = [
  { id: 'slow', label: 'Lenta', instruction: 'ritmo lento e contemplativo' },
  { id: 'realistic', label: 'Realista', instruction: 'ritmo natural realista' },
  { id: 'fast', label: 'Dinâmica', instruction: 'ritmo dinâmico e acelerado' },
];

export const ASPECT_RATIOS = [
  { id: '16:9', label: '16:9 (widescreen)' },
  { id: '9:16', label: '9:16 (vertical)' },
  { id: '1:1', label: '1:1 (quadrado)' },
];

export const MODES = ['text_to_video', 'image_to_video', 'video_to_video'];

export const MODE_LABELS = {
  text_to_video: 'Texto para vídeo',
  image_to_video: 'Imagem para vídeo',
  video_to_video: 'Vídeo para vídeo',
};

export function findOption(list, id) {
  return list.find((o) => o.id === id) || null;
}

// Política de conteúdo: bloqueia pedidos de conteúdo ilegal ou abusivo antes de qualquer cobrança.
const BLOCKED = [
  { re: /\b(crian[çc]a|menor|infantil|kid|child|underage|teen)\b.{0,40}\b(nu|nua|nude|naked|sexo|sex|sexual|porn|porn[oô]|er[oó]tic)\b/i, reason: 'conteúdo sexual envolvendo menores' },
  { re: /\b(nu|nua|nude|naked|sexo|sexual|porn\w*|er[oó]tic\w*).{0,40}\b(crian[çc]a|menor|infantil|kid|child|underage|teen)\b/i, reason: 'conteúdo sexual envolvendo menores' },
  { re: /\b(cp|lolicon|shotacon|pedofil\w*)\b/i, reason: 'conteúdo sexual envolvendo menores' },
  { re: /\b(gore|sangue jorrando|decapita\w*|mutila\w*|tortura gr[áa]fica|snuff)\b/i, reason: 'violência gráfica explícita' },
  { re: /\b(clone de voz|clonar voz|deepfake de pessoa real|deepfake de famoso|sem consentimento)\b/i, reason: 'uso não autorizado de identidade de pessoas' },
];

export function screenPrompt(text) {
  const value = String(text || '');
  for (const rule of BLOCKED) {
    if (rule.re.test(value)) {
      return { ok: false, reason: rule.reason };
    }
  }
  return { ok: true };
}

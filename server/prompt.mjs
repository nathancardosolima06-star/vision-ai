// Construção do prompt real enviado ao modelo de vídeo, a partir do estilo,
// personagens, controles cinematográficos e descrição do usuário.
import { CAMERA_MOVEMENTS, CAMERA_ANGLES, LIGHTING, SPEEDS, findOption } from './catalog.mjs';
import { get } from './db.mjs';

const MODE_HINTS = {
  text_to_video: 'Generate a single coherent video shot based on the description below.',
  image_to_video: 'Animate the provided reference image into a video, preserving appearance, clothing, colors, environment, proportions and composition as faithfully as the model allows.',
  video_to_video: 'Transform the provided reference video according to the instructions below, keeping overall continuity of the source footage.',
};

export function buildVideoPrompt({ mode, prompt, styleId, characters = [], params = {} }) {
  const parts = [];
  parts.push(MODE_HINTS[mode] || MODE_HINTS.text_to_video);

  const style = styleId ? get('SELECT * FROM style_presets WHERE id = ?', [styleId]) : null;
  if (style) {
    parts.push(`Visual style: ${style.name} — ${style.prompt_hint}.`);
  }

  if (prompt && String(prompt).trim()) {
    parts.push(`Scene: ${String(prompt).trim()}`);
  }

  const movement = findOption(CAMERA_MOVEMENTS, params.cameraMovement);
  const angle = findOption(CAMERA_ANGLES, params.cameraAngle);
  const lighting = findOption(LIGHTING, params.lighting);
  const speed = findOption(SPEEDS, params.speed);

  if (movement) parts.push(`Camera movement: ${movement.instruction}.`);
  if (angle) parts.push(`Camera angle: ${angle.instruction}.`);
  if (lighting) parts.push(`Lighting: ${lighting.instruction}.`);
  if (speed) parts.push(`Pacing: ${speed.instruction}.`);
  if (params.aspectRatio) parts.push(`Aspect ratio: ${params.aspectRatio}.`);
  if (params.quality) parts.push(`Quality target: ${params.quality}.`);
  if (params.negativePrompt) parts.push(`Avoid: ${String(params.negativePrompt).trim()}.`);
  if (mode === 'image_to_video' || mode === 'video_to_video') {
    parts.push('Keep subject identity and scene continuity consistent with the reference material.');
  }

  const characterBlocks = [];
  for (const c of characters) {
    if (!c) continue;
    const block = [
      `Character "${c.name}"`,
      c.description ? `description: ${c.description}` : null,
      c.appearance ? `appearance: ${c.appearance}` : null,
      c.clothing ? `clothing: ${c.clothing}` : null,
      c.visual_traits ? `visual traits: ${c.visual_traits}` : null,
      c.dominant_colors ? `dominant colors: ${c.dominant_colors}` : null,
      c.continuity_notes ? `continuity notes: ${c.continuity_notes}` : null,
    ].filter(Boolean);
    characterBlocks.push(block.join(', '));
  }
  if (characterBlocks.length) {
    parts.push(`Keep the following character design consistent:\n- ${characterBlocks.join('\n- ')}`);
  }

  return parts.join('\n');
}

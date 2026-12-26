// EDITOR DE VÍDEO — processamento real de mídia com ffmpeg.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { get, uid, nowIso } from './db.mjs';
import { assetFilePath, saveGeneratedAsset, UPLOAD_DIR } from './media.mjs';

const FONT_CANDIDATES = [
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/liberation/LiberationSans-Regular.ttf',
  '/usr/share/fonts/TTF/DejaVuSans.ttf',
];

export function ffmpegAvailable() {
  try {
    const r = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8', timeout: 5000 });
    return r.status === 0;
  } catch {
    return false;
  }
}

export function findFont() {
  return FONT_CANDIDATES.find((f) => fs.existsSync(f)) || null;
}

export function editorCapabilities() {
  const ffmpeg = ffmpegAvailable();
  return {
    ffmpeg,
    textOverlay: ffmpeg && !!findFont(),
    fontFile: findFont(),
    trim: ffmpeg,
    concat: ffmpeg,
    transitionFade: ffmpeg,
    audioMix: ffmpeg,
    exportMp4: ffmpeg,
    message: ffmpeg
      ? 'Editor com processamento real disponível (ffmpeg instalado no servidor).'
      : 'Processamento real de mídia indisponível: o ffmpeg não está instalado no servidor. Nenhum corte, transição ou exportação é simulado.',
  };
}

function safeFileName(value) {
  return String(value || 'arquivo').replace(/[^\w.\-]+/g, '_').slice(0, 80);
}

function runFfmpeg(args, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    const timer = setTimeout(() => {
      proc.kill('SIGKILL');
      reject(new Error('Tempo limite excedido no processamento de mídia.'));
    }, timeoutMs);
    proc.stderr.on('data', (c) => {
      stderr += c.toString();
      if (stderr.length > 20000) stderr = stderr.slice(-10000);
    });
    proc.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stderr);
      else reject(new Error(`ffmpeg falhou (código ${code}): ${stderr.slice(-600)}`));
    });
  });
}

export function normalizeTimeline(input = {}, userId) {
  const clips = Array.isArray(input.clips) ? input.clips : [];
  if (!clips.length) throw Object.assign(new Error('Adicione ao menos um clipe à linha do tempo.'), { status: 400 });
  if (clips.length > 40) throw Object.assign(new Error('Limite de 40 clipes por projeto no editor.'), { status: 400 });
  const assets = [];
  const normClips = clips.map((c, idx) => {
    const asset = get('SELECT * FROM uploaded_assets WHERE id = ? AND user_id = ?', [String(c.assetId || ''), userId]);
    if (!asset || asset.kind !== 'video') throw Object.assign(new Error(`Clipe ${idx + 1}: vídeo não encontrado na sua conta.`), { status: 400 });
    const start = Math.max(0, Number(c.trimStart) || 0);
    const end = c.trimEnd !== undefined && c.trimEnd !== null && c.trimEnd !== '' ? Number(c.trimEnd) : null;
    if (end !== null && end <= start) throw Object.assign(new Error(`Clipe ${idx + 1}: o fim do corte precisa ser maior que o início.`), { status: 400 });
    assets.push(asset);
    return { asset, file: assetFilePath(asset), start, end, duration: end !== null ? end - start : Math.max(0, (asset.duration_sec || 0) - start) };
  });
  const texts = (Array.isArray(input.texts) ? input.texts : [])
    .map((t) => ({ text: String(t.text || '').trim().slice(0, 200), start: Math.max(0, Number(t.start) || 0), end: Number(t.end) || 0, position: ['top', 'center', 'bottom'].includes(t.position) ? t.position : 'bottom' }))
    .filter((t) => t.text);
  const audio = input.audio && input.audio.assetId ? input.audio : null;
  if (audio) {
    const a = get('SELECT * FROM uploaded_assets WHERE id = ? AND user_id = ?', [String(audio.assetId), userId]);
    if (!a || a.kind !== 'audio') throw Object.assign(new Error('Trilha de áudio não encontrada na sua conta.'), { status: 400 });
    assets.push(a);
  }
  return {
    clips: normClips,
    texts,
    audio: audio ? { asset: assets[assets.length - 1], volume: Math.min(2, Math.max(0, Number(audio.volume ?? 1))) } : null,
    transition: input.transition === 'fade' ? 'fade' : 'none',
    transitionDuration: Math.min(1.5, Math.max(0.2, Number(input.transitionDuration) || 0.5)),
    resolution: ['720p', '1080p', '2k', '4k'].includes(String(input.resolution)) ? String(input.resolution) : '720p',
  };
}

const RENDER_SIZE = { '720p': [1280, 720], '1080p': [1920, 1080], '2k': [2560, 1440], '4k': [3840, 2160] };

export async function renderTimeline(user, input, { maxDurationSec = 1200, maxResolution = '4k' } = {}) {
  const caps = editorCapabilities();
  if (!caps.ffmpeg) {
    throw Object.assign(new Error(caps.message), { status: 503, code: 'editor_unavailable' });
  }
  const tl = normalizeTimeline(input, user.id);
  const order = ['720p', '1080p', '2k', '4k'];
  if (order.indexOf(tl.resolution) > order.indexOf(String(maxResolution).toLowerCase())) {
    throw Object.assign(new Error(`Resolução ${tl.resolution} acima do limite do seu plano/conta (${maxResolution}).`), { status: 403 });
  }
  if (tl.texts.length && !caps.textOverlay) {
    throw Object.assign(new Error('Textos sobrepostos exigem uma fonte instalada no servidor (não encontrada). Remova os textos ou instale fontes no servidor.'), { status: 503, code: 'text_unavailable' });
  }
  const totalDuration = tl.clips.reduce((s, c) => s + c.duration, 0);
  if (totalDuration > maxDurationSec) {
    throw Object.assign(new Error(`Duração total (${totalDuration.toFixed(1)}s) excede o limite de ${maxDurationSec}s do seu plano/conta.`), { status: 403 });
  }

  const [W, H] = RENDER_SIZE[tl.resolution];
  const work = path.join(UPLOAD_DIR, 'work');
  fs.mkdirSync(work, { recursive: true });
  const stamp = uid('render_');
  const workDir = path.join(work, stamp);
  fs.mkdirSync(workDir, { recursive: true });
  try {
    // 1) Normaliza cada clipe (corte real + escala/pad)
    const segFiles = [];
    for (let i = 0; i < tl.clips.length; i += 1) {
      const c = tl.clips[i];
      const segOut = path.join(workDir, `seg_${i}.mp4`);
      const args = ['-y'];
      if (c.start > 0) args.push('-ss', String(c.start));
      args.push('-i', c.file);
      if (c.end !== null) args.push('-t', String(Math.max(0.05, c.end - c.start)));
      args.push(
        '-an', '-vf', `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black,fps=30,format=yuv420p`,
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-movflags', '+faststart', segOut,
      );
      await runFfmpeg(args);
      if (!fs.existsSync(segOut) || fs.statSync(segOut).size < 100) throw new Error(`Falha ao processar o clipe ${i + 1}.`);
      segFiles.push(segOut);
    }

    // 2) Concatenação com corte seco ou transição fade (xfade)
    const listFile = path.join(workDir, 'list.txt');
    const baseOut = path.join(workDir, 'base.mp4');
    if (tl.transition === 'fade' && segFiles.length > 1) {
      const durations = [];
      for (const s of segFiles) {
        const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', s], { encoding: 'utf8' });
        const d = parseFloat(String(r.stdout || '').trim());
        durations.push(Number.isFinite(d) && d > 0 ? d : 1);
      }
      const inputs = segFiles.flatMap((f) => ['-i', f]);
      const d = tl.transitionDuration;
      let filter = '';
      let prev = '[0:v]';
      let offset = 0;
      for (let i = 1; i < segFiles.length; i += 1) {
        offset += Math.max(0.05, durations[i - 1] - d);
        const outLabel = i === segFiles.length - 1 ? '[vx]' : `[v${i}]`;
        filter += `${prev}[${i}:v]xfade=transition=fade:duration=${d}:offset=${offset.toFixed(3)}${outLabel};`;
        prev = outLabel;
      }
      filter = filter.replace(/;($)/, '');
      await runFfmpeg([...inputs, '-filter_complex', filter, '-map', '[vx]', '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', baseOut]);
    } else {
      fs.writeFileSync(listFile, segFiles.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join('\n'));
      await runFfmpeg(['-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', '-movflags', '+faststart', baseOut]);
    }
    if (!fs.existsSync(baseOut)) throw new Error('Falha ao montar a linha do tempo.');

    // 3) Textos sobrepostos e trilha de áudio
    const font = caps.fontFile;
    const hasTexts = tl.texts.length > 0;
    const hasAudio = !!tl.audio;
    const finalOut = path.join(workDir, 'final.mp4');
    if (hasTexts || hasAudio) {
      const args = ['-y', '-i', baseOut];
      if (hasAudio) args.push('-stream_loop', '-1', '-i', tl.audio.asset.storage_path ? assetFilePath(tl.audio.asset) : path.join(UPLOAD_DIR, tl.audio.asset.storage_path));
      if (hasTexts) {
        const filters = tl.texts.map((t) => {
          const y = t.position === 'top' ? 'h*0.08' : t.position === 'center' ? 'h*0.46' : 'h*0.84';
          const enable = t.end > t.start ? `:enable='between(t,${t.start.toFixed(2)},${t.end.toFixed(2)})'` : '';
          const esc = t.text.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'").replace(/%/g, '\\%').replace(/\n/g, ' ');
          return `drawtext=fontfile=${font}:text='${esc}':fontcolor=white:fontsize=${Math.round(H / 18)}:borderw=3:bordercolor=black@0.8:x=(w-text_w)/2:y=${y}${enable}`;
        });
        args.push('-vf', filters.join(','));
      }
      if (hasAudio) {
        args.push('-filter_complex', `[1:a]volume=${tl.audio.volume}[aout]`, '-map', '0:v', '-map', '[aout]', '-c:a', 'aac', '-b:a', '160k', '-shortest');
      } else {
        args.push('-an');
      }
      args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', finalOut);
      await runFfmpeg(args);
    } else {
      fs.copyFileSync(baseOut, finalOut);
    }
    const bytes = fs.readFileSync(finalOut);
    if (!bytes.length) throw new Error('Exportação vazia.');
    const asset = saveGeneratedAsset({ userId: user.id, bytes, mime: 'video/mp4', originalName: `visionai-edit-${stamp}.mp4`, kind: 'video' });
    return {
      assetId: asset.id,
      storedFile: asset.storage_path,
      originalName: asset.original_name,
      sizeBytes: asset.size_bytes,
      durationSec: asset.duration_sec,
      resolution: tl.resolution,
      clips: tl.clips.length,
      texts: tl.texts.length,
      hasAudio,
      transition: tl.transition,
      status: 'completed',
    };
  } finally {
    fs.rm(workDir, { recursive: true, force: true }, () => {});
  }
}

export { nowIso, safeFileName };

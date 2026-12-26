// Mídia: uploads validados, leitura de duração real dos arquivos e streaming seguro de ativos.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import Busboy from 'busboy';
import jwt from 'jsonwebtoken';
import { run, get, uid, nowIso, STORAGE_DIR } from './db.mjs';
import { MAX_UPLOAD_BYTES } from './plans.mjs';

export const UPLOAD_DIR = path.join(STORAGE_DIR, 'uploads');

const IMAGE_MIMES = {
  'image/png': ['png'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/webp': ['webp'],
};
const VIDEO_MIMES = {
  'video/mp4': ['mp4', 'm4v'],
  'video/webm': ['webm'],
  'video/quicktime': ['mov'],
};
const AUDIO_MIMES = {
  'audio/mpeg': ['mp3'],
  'audio/wav': ['wav'],
  'audio/x-wav': ['wav'],
  'audio/webm': ['webm'],
  'audio/ogg': ['ogg'],
  'audio/mp4': ['m4a', 'mp4'],
};

export function mimeKind(mime) {
  if (IMAGE_MIMES[mime]) return 'image';
  if (VIDEO_MIMES[mime]) return 'video';
  if (AUDIO_MIMES[mime]) return 'audio';
  return null;
}

export function allowedExtensions(mime, kind) {
  const table = kind === 'image' ? IMAGE_MIMES : kind === 'video' ? VIDEO_MIMES : AUDIO_MIMES;
  return table[mime] || null;
}

// ---------------- Leitura de duração real (sem depender de ffmpeg no servidor) ----------------
function readRange(fd, position, length) {
  const buf = Buffer.alloc(length);
  const bytes = fs.readSync(fd, buf, 0, length, position);
  return buf.subarray(0, bytes);
}

function parseMp4Duration(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    let offset = 0;
    while (offset + 8 <= size) {
      const header = readRange(fd, offset, 16);
      if (header.length < 8) break;
      let boxSize = header.readUInt32BE(0);
      const boxType = header.subarray(4, 8).toString('ascii');
      let headerLen = 8;
      if (boxSize === 1) {
        if (header.length < 16) break;
        boxSize = Number(header.readBigUInt64BE(8));
        headerLen = 16;
      } else if (boxSize === 0) {
        boxSize = size - offset;
      }
      if (boxSize < headerLen) break;
      if (boxType === 'moov') {
        const moov = readRange(fd, offset + headerLen, Math.min(boxSize - headerLen, 32 * 1024 * 1024));
        const idx = moov.indexOf(Buffer.from('mvhd', 'ascii'));
        if (idx >= 0) {
          const version = moov[idx + 4];
          let timescale;
          let duration;
          if (version === 1) {
            timescale = moov.readUInt32BE(idx + 4 + 4 + 16);
            duration = Number(moov.readBigUInt64BE(idx + 4 + 4 + 20));
          } else {
            timescale = moov.readUInt32BE(idx + 4 + 4 + 8);
            duration = moov.readUInt32BE(idx + 4 + 4 + 12);
          }
          if (timescale > 0 && duration > 0) return duration / timescale;
        }
        return null;
      }
      offset += boxSize;
    }
    return null;
  } catch {
    return null;
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      /* ignore */
    }
  }
}

function parseWebmDuration(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r');
    let buf;
    try {
      const headSize = Math.min(fs.fstatSync(fd).size, 8 * 1024 * 1024);
      buf = readRange(fd, 0, headSize);
    } finally {
      fs.closeSync(fd);
    }
    const infoSig = Buffer.from([0x15, 0x49, 0xa9, 0x66]);
    const infoIdx = buf.indexOf(infoSig);
    if (infoIdx < 0) return null;
    // Varint (EBML) length do elemento Info
    const readVint = (pos) => {
      const first = buf[pos];
      let len = 1;
      let mask = 0x80;
      while (len <= 8 && !(first & mask)) {
        mask >>= 1;
        len += 1;
      }
      if (len > 8) return null;
      let value = first & (mask - 1);
      for (let i = 1; i < len; i += 1) value = value * 256 + buf[pos + i];
      return { length: len, value };
    };
    const sizeField = readVint(infoIdx + 4);
    if (!sizeField) return null;
    let pos = infoIdx + 4 + sizeField.length;
    const end = Math.min(pos + sizeField.value, buf.length);
    let timecodeScale = 1000000;
    let duration = null;
    while (pos + 2 <= end) {
      const idLenInfo = readVint(pos);
      if (!idLenInfo) break;
      const idBytes = buf.subarray(pos, pos + idLenInfo.length);
      const idHex = [...idBytes].map((b) => b.toString(16).padStart(2, '0')).join('');
      pos += idLenInfo.length;
      const size = readVint(pos);
      if (!size) break;
      pos += size.length;
      const payload = buf.subarray(pos, pos + size.value);
      if (idHex === '2ad7b1') {
        let v = 0;
        for (const b of payload) v = v * 256 + b;
        timecodeScale = v || 1000000;
      } else if (idHex === '4489') {
        if (payload.length === 4) duration = payload.readFloatBE(0);
        else if (payload.length === 8) duration = payload.readDoubleBE(0);
      }
      pos += size.value;
      if (duration !== null) break;
    }
    if (duration === null) return null;
    return (duration * timecodeScale) / 1e9;
  } catch {
    return null;
  }
}

function parseWavDuration(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r');
    try {
      const head = readRange(fd, 0, 44);
      if (head.subarray(0, 4).toString('ascii') !== 'RIFF') return null;
      const fileSize = fs.fstatSync(fd).size;
      let byteRate = head.readUInt32LE(28);
      let pos = 12;
      let dataSize = fileSize - 44;
      while (pos + 8 <= fileSize) {
        const chunk = readRange(fd, pos, 8);
        const id = chunk.subarray(0, 4).toString('ascii');
        const size = chunk.readUInt32LE(4);
        if (id === 'fmt ') byteRate = readRange(fd, pos + 16, 4).readUInt32LE(0);
        if (id === 'data') {
          dataSize = size;
          break;
        }
        pos += 8 + size + (size % 2);
      }
      if (!byteRate) return null;
      return dataSize / byteRate;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

export function probeDuration(filePath, mime) {
  const ext = path.extname(filePath).toLowerCase();
  if (mime === 'video/webm' || mime === 'audio/webm' || ext === '.webm') return parseWebmDuration(filePath);
  if (['video/mp4', 'video/quicktime', 'audio/mp4'].includes(mime) || ['.mp4', '.m4v', '.mov', '.m4a'].includes(ext)) {
    return parseMp4Duration(filePath);
  }
  if (['audio/wav', 'audio/x-wav'].includes(mime) || ext === '.wav') return parseWavDuration(filePath);
  return null;
}

// ---------------- Upload via streaming (busboy) ----------------
export function receiveUpload(req, res, { kind: requiredKind = null } = {}) {
  return new Promise((resolve, reject) => {
    let bb;
    try {
      bb = Busboy({ headers: req.headers, limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });
    } catch (err) {
      reject(Object.assign(new Error('Upload inválido.'), { status: 400 }));
      return;
    }
    let handled = false;
    let fileAccepted = false;
    const fail = (message, status = 400) => {
      if (handled) return;
      handled = true;
      reject(Object.assign(new Error(message), { status }));
    };
    req.on('aborted', () => fail('Upload interrompido pelo cliente.', 499));

    bb.on('file', (fieldname, file, info) => {
      const { filename, mimeType } = info;
      const mime = String(mimeType || '').toLowerCase();
      const kind = mimeKind(mime);
      if (!kind) {
        file.resume();
        fail(`Tipo de arquivo não suportado (${mime || 'desconhecido'}). Imagens: PNG, JPG, JPEG, WEBP. Vídeos: MP4, WEBM, MOV. Áudio: MP3, WAV, OGG.`);
        return;
      }
      if (requiredKind && kind !== requiredKind) {
        file.resume();
        fail(`Este campo aceita apenas arquivos do tipo ${requiredKind}.`);
        return;
      }
      const ext = path.extname(String(filename || '')).toLowerCase().replace('.', '');
      const allowed = allowedExtensions(mime, kind);
      if (!allowed || !allowed.includes(ext)) {
        file.resume();
        fail(`Extensão .${ext || '?'} não corresponde ao tipo ${mime}. Extensões aceitas: ${allowed ? allowed.join(', ') : '-'}.`);
        return;
      }
      fileAccepted = true;
      const assetId = uid('ast_');
      const storedName = `${assetId}.${ext}`;
      const filePath = path.join(UPLOAD_DIR, storedName);
      const out = fs.createWriteStream(filePath);
      let size = 0;
      let truncated = false;

      file.on('data', (chunk) => {
        size += chunk.length;
      });
      file.on('limit', () => {
        truncated = true;
        out.destroy();
        fs.rm(filePath, { force: true }, () => {});
        fail('Arquivo maior que o limite de 1 GB.', 413);
      });
      out.on('error', () => fail('Falha ao gravar o arquivo.', 500));
      file.pipe(out);
      out.on('close', () => {
        if (truncated || handled) return;
        handled = true;
        resolve({
          assetId,
          storedName,
          filePath,
          originalName: String(filename || 'arquivo').slice(0, 180),
          mime,
          kind,
          size,
        });
      });
    });
    bb.on('error', () => fail('Não foi possível processar o upload.', 400));
    bb.on('finish', () => {
      // O stream de destino pode terminar alguns ticks depois do parser; quando um
      // arquivo aceito já está sendo gravado, quem resolve é o 'close' do write stream.
      if (!handled && !fileAccepted) fail('Nenhum arquivo recebido.');
    });
    req.pipe(bb);
  });
}

export function saveAssetRow({ assetId, userId, kind, originalName, mime, size, durationSec, storedName }) {
  run(
    `INSERT INTO uploaded_assets (id, user_id, kind, original_name, mime, size_bytes, duration_sec, storage_path, created_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    [assetId, userId, kind, originalName, mime, size, durationSec, storedName, nowIso()],
  );
  return get('SELECT * FROM uploaded_assets WHERE id = ?', [assetId]);
}

export function saveGeneratedAsset({ userId, bytes, mime, originalName, kind = 'video' }) {
  const assetId = uid('ast_');
  const ext = mime === 'video/webm' ? 'webm' : mime === 'video/quicktime' ? 'mov' : mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : mime === 'image/jpeg' ? 'jpg' : 'mp4';
  const storedName = `${assetId}.${ext}`;
  const filePath = path.join(UPLOAD_DIR, storedName);
  fs.writeFileSync(filePath, bytes);
  const durationSec = probeDuration(filePath, mime);
  return saveAssetRow({ assetId, userId, kind, originalName, mime, size: bytes.length, durationSec, storedName });
}

export function assetFilePath(asset) {
  return path.join(UPLOAD_DIR, path.basename(asset.storage_path));
}

// ---------------- Token de acesso a ativos (o elemento <video> não envia cabeçalhos) ----------------
export function signAssetToken(assetId, userId, ttl = '6h', secret = null) {
  return jwt.sign({ asset: assetId, sub: userId, purpose: 'asset' }, secret || assetSecrets(), { expiresIn: ttl });
}

let assetSecret = null;
function assetSecrets() {
  if (process.env.VISIONAI_SESSION_SECRET) return process.env.VISIONAI_SESSION_SECRET;
  if (!assetSecret) {
    const file = path.join(STORAGE_DIR, '.session-secret');
    assetSecret = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : crypto.randomBytes(32).toString('hex');
  }
  return assetSecret;
}

export function verifyAssetToken(token) {
  try {
    return jwt.verify(token, assetSecrets());
  } catch {
    return null;
  }
}

export function publicAssetUrl(req, assetId, userId, ttl = '2h') {
  const base = process.env.VISIONAI_PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
  const token = signAssetToken(assetId, userId, ttl);
  return `${base}/api/assets/${assetId}/content?t=${token}`;
}

export function publicBaseUrl(req) {
  return process.env.VISIONAI_PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
}

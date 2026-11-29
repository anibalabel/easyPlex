import path from 'node:path';
import multer from 'multer';
import { env } from '../config/env.js';
import { execute, nowIso, queryOne } from '../db/mysql.js';
import { ensureUploadedFilesTable } from '../db/schema.js';
import { randomHex } from '../services/crypto.js';
import { resolveRequestBaseUrl } from '../services/playback.js';
import {
  deleteObjectR2,
  getObjectR2,
  getR2CandidateMediaKeys,
  getR2Config,
  getR2MediaKey,
  putObjectR2,
} from '../services/r2.js';

// 1x1 transparent PNG fallback when branding assets haven't been uploaded yet
const TRANSPARENT_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.srt': 'text/plain; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8',
  '.ass': 'text/plain; charset=utf-8',
  '.m3u': 'audio/x-mpegurl',
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.mp4': 'video/mp4',
  '.json': 'application/json',
  '.apk': 'application/vnd.android.package-archive',
};

const BRANDING_EXTS = ['.svg', '.png', '.jpg', '.jpeg', '.webp'];
const FIXED_BRANDING_STEMS = new Set([
  'logo',
  'minilogo',
  'minimizedlogo',
  'episode',
  'mediahome',
  'notificationicon',
  'splash',
  'custombanner',
]);

const FOLDER_ALIASES = {
  featured: ['featured', 'movies'],
  top10: ['top10', 'movies'],
  mangas: ['mangas', 'animes'],
  branding: ['branding', 'public', 'splash', 'custombanner'],
  splash: ['splash', 'branding'],
  custombanner: ['custombanner', 'branding'],
  offline_proofs: ['offline_payments', 'offline_proofs'],
  offline_payments: ['offline_payments', 'offline_proofs'],
  credit_proofs: ['credit_payments', 'offline_payments', 'credit_proofs'],
  credit_payments: ['credit_payments', 'offline_payments', 'credit_proofs'],
  subtitles: ['subtitles', 'substitles'],
  substitles: ['substitles', 'subtitles'],
  reels: ['reels_videos', 'reels'],
  reels_videos: ['reels_videos', 'reels'],
};

function guessMimeType(filename, fallback = 'application/octet-stream') {
  const clean = String(filename || '').split('?')[0];
  const ext = path.posix.extname(clean).toLowerCase();
  return MIME_BY_EXT[ext] || fallback;
}

export function ensureStorageDir(subDir) {
  return String(subDir || 'misc').replace(/[^a-zA-Z0-9_-]/g, '');
}

function expandFolderAliases(subDir) {
  const input = Array.isArray(subDir) ? subDir : [subDir];
  const out = [];
  for (const raw of input) {
    const clean = ensureStorageDir(raw);
    if (!clean) continue;
    const aliases = FOLDER_ALIASES[clean.toLowerCase()] || [clean];
    for (const a of aliases) {
      if (!out.includes(a)) out.push(a);
    }
    if (!out.includes(clean)) out.push(clean);
  }
  return out;
}

function expandFilenameVariants(safeName) {
  if (!safeName) return [];
  const ext = path.posix.extname(safeName);
  const stem = path.posix.basename(safeName, ext);
  const out = [safeName];
  if (FIXED_BRANDING_STEMS.has(stem.toLowerCase())) {
    const casingVariants = stem.toLowerCase() === 'minilogo'
      ? [stem, 'miniLogo']
      : stem.toLowerCase() === 'minimizedlogo'
      ? [stem, 'minimizedLogo']
      : stem.toLowerCase() === 'notificationicon'
      ? [stem, 'notificationIcon']
      : [stem];
    for (const s of casingVariants) {
      for (const e of BRANDING_EXTS) {
        const cand = `${s}${e}`;
        if (!out.includes(cand)) out.push(cand);
      }
    }
  }
  return out;
}

function isMutableAsset(folder, safeName, options = {}) {
  if (options.fixedStem || options.fixedFilename) return true;
  if (['branding', 'splash', 'custombanner', 'public'].includes(folder)) return true;
  const stem = path.posix.basename(safeName, path.posix.extname(safeName)).toLowerCase();
  return FIXED_BRANDING_STEMS.has(stem);
}

async function getActiveR2Config() {
  try {
    const settings = await queryOne('SELECT * FROM settings ORDER BY id ASC LIMIT 1');
    return getR2Config(settings);
  } catch {
    return { enabled: false };
  }
}

async function cleanupFixedStemVariants(folder, cleanName, fixedStem, r2Cfg, bucket) {
  if (!fixedStem) return;
  const currentExt = path.posix.extname(cleanName).toLowerCase();
  const staleNames = BRANDING_EXTS.filter((ext) => ext !== currentExt).map((ext) => `${fixedStem}${ext}`);

  if (r2Cfg?.enabled) {
    const currentKey = getR2MediaKey(folder, cleanName);
    const staleKeys = new Set();
    for (const name of staleNames) {
      for (const k of getR2CandidateMediaKeys(folder, name, r2Cfg)) {
        if (k !== currentKey) staleKeys.add(k);
      }
    }
    await Promise.all([...staleKeys].map((k) => deleteObjectR2(r2Cfg, k).catch(() => false)));
    return;
  }

  if (bucket) {
    await Promise.all(staleNames.map((name) => bucket.delete?.(`${folder}/${name}`).catch(() => false)));
    return;
  }

  await ensureUploadedFilesTable();
  if (staleNames.length) {
    const ph = staleNames.map(() => '?').join(',');
    await execute(`DELETE FROM uploaded_files WHERE folder = ? AND filename IN (${ph})`, [folder, ...staleNames]).catch(
      () => null
    );
  }
}

export async function persistUploadedFile(subDir, filename, buffer, mimeType, options = {}) {
  const folder = ensureStorageDir(subDir);
  const cleanName = path.posix.basename(String(filename || 'file').replace(/\\/g, '/'));
  const resolvedMime = mimeType || guessMimeType(cleanName);
  const cacheControl = isMutableAsset(folder, cleanName, options)
    ? 'public, max-age=300, must-revalidate'
    : 'public, max-age=31536000, immutable';

  const r2Cfg = options.r2Config || (await getActiveR2Config());
  if (r2Cfg.enabled) {
    await cleanupFixedStemVariants(folder, cleanName, options.fixedStem, r2Cfg, null);
    const key = getR2MediaKey(folder, cleanName);
    await putObjectR2(r2Cfg, {
      key,
      buffer,
      contentType: resolvedMime,
      cacheControl,
    });
    return { storage: 'r2', key };
  }

  const bucket = env.storageBucket;
  if (bucket) {
    await cleanupFixedStemVariants(folder, cleanName, options.fixedStem, null, bucket);
    await bucket.put(`${folder}/${cleanName}`, buffer, {
      httpMetadata: { contentType: resolvedMime, cacheControl },
    });
    return { storage: 'bucket', key: `${folder}/${cleanName}` };
  }

  await cleanupFixedStemVariants(folder, cleanName, options.fixedStem, null, null);
  await ensureUploadedFilesTable();
  const now = nowIso();
  await execute(
    `INSERT INTO uploaded_files (folder, filename, mime_type, size_bytes, content, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE mime_type = VALUES(mime_type), size_bytes = VALUES(size_bytes), content = VALUES(content), updated_at = VALUES(updated_at)`,
    [folder, cleanName, resolvedMime, buffer.length, buffer, now, now]
  );
  return { storage: 'mysql', key: `${folder}/${cleanName}` };
}

function makeUploadSaverMiddleware(subDir, { fixedFilename = null, fixedStem = null, preserveExtension = true } = {}) {
  return async (req, _res, next) => {
    try {
      const files = req.file ? [req.file] : Array.isArray(req.files) ? req.files : [];
      for (const f of files) {
        if (!f || !f.buffer) continue;
        const ext = preserveExtension ? path.posix.extname(f.originalname || '').toLowerCase() : '';
        const finalName = fixedFilename || (fixedStem ? `${fixedStem}${ext || '.png'}` : `${Date.now()}-${randomHex(8)}${ext}`);
        f.filename = finalName;
        const saved = await persistUploadedFile(subDir, finalName, f.buffer, f.mimetype || guessMimeType(finalName), {
          fixedFilename,
          fixedStem,
        });
        f.storage = saved.storage;
        f.r2Key = saved.key;
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function createDiskUpload(subDir, { fixedFilename = null, fixedStem = null, preserveExtension = true, maxSizeMb = 25 } = {}) {
  const safeMaxMb = Math.min(95, Number(maxSizeMb || 25));
  const memMulter = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: safeMaxMb * 1024 * 1024 },
  });
  const saver = makeUploadSaverMiddleware(subDir, { fixedFilename, fixedStem, preserveExtension });
  return {
    single: (field) => [memMulter.single(field), saver],
    array: (field, maxCount) => [memMulter.array(field, maxCount), saver],
    any: () => [memMulter.any(), saver],
  };
}

export const createUpload = createDiskUpload;

export function publicStorageUrl(req, apiPrefix, filename) {
  const base = resolveRequestBaseUrl(req);
  const cleanPrefix = String(apiPrefix || '').replace(/\/+$/, '');
  return `${base}${cleanPrefix}/${encodeURIComponent(filename)}`;
}

function sendBinaryAsset(res, buffer, { contentType, cacheControl, etag = '', lastModified = '', storage = '' }) {
  res.setHeader('Content-Type', contentType || 'application/octet-stream');
  res.setHeader('Cache-Control', cacheControl || 'public, max-age=86400');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (etag) res.setHeader('ETag', etag);
  if (lastModified) res.setHeader('Last-Modified', lastModified);
  if (storage) res.setHeader('X-Storage-Backend', storage);
  return res.send(buffer);
}

export async function sendStoredFile(res, subDir, filename, fallbackFlag = null, options = {}) {
  const folders = expandFolderAliases(subDir);
  const rawTarget = String(filename || '').trim();
  const safeName = path.posix.basename(rawTarget.replace(/\\/g, '/').split('?')[0]);
  if (!safeName && !fallbackFlag) {
    return res.status(404).json({ message: 'File not found.' });
  }

  const mutable = folders.some((f) => isMutableAsset(f, safeName));
  const cacheControl = mutable ? 'public, max-age=0, must-revalidate' : 'public, max-age=86400';

  try {
    if (safeName) {
      const r2Cfg = options.r2Config || (await getActiveR2Config());
      if (r2Cfg.enabled) {
        const candidateKeys = [];
        for (const f of folders) {
          for (const k of getR2CandidateMediaKeys(f, rawTarget || safeName, r2Cfg)) {
            if (!candidateKeys.includes(k)) candidateKeys.push(k);
          }
        }
        for (const key of candidateKeys) {
          const obj = await getObjectR2(r2Cfg, key).catch(() => null);
          if (!obj?.exists) continue;
          const ab = await obj.response.arrayBuffer();
          const r2Mime = obj.response.headers.get('content-type') || '';
          const effectiveMime =
            r2Mime && r2Mime !== 'application/octet-stream' && r2Mime !== 'binary/octet-stream'
              ? r2Mime
              : guessMimeType(key);
          return sendBinaryAsset(res, Buffer.from(ab), {
            contentType: effectiveMime,
            cacheControl,
            etag: obj.response.headers.get('etag') || '',
            lastModified: obj.response.headers.get('last-modified') || '',
            storage: 'cloudflare-r2',
          });
        }
      }

      const bucket = env.storageBucket;
      if (bucket) {
        const nameVariants = expandFilenameVariants(safeName);
        for (const f of folders) {
          for (const name of nameVariants) {
            const obj = await bucket.get(`${f}/${name}`);
            if (!obj) continue;
            const ab = await obj.arrayBuffer();
            const metaMime = obj.httpMetadata?.contentType || '';
            return sendBinaryAsset(res, Buffer.from(ab), {
              contentType:
                metaMime && metaMime !== 'application/octet-stream' ? metaMime : guessMimeType(name),
              cacheControl,
              storage: 'r2-binding',
            });
          }
        }
      }

      await ensureUploadedFilesTable();
      const nameVariants = expandFilenameVariants(safeName);
      const folderPh = folders.map(() => '?').join(',');
      const namePh = nameVariants.map(() => '?').join(',');
      const row = await queryOne(
        `SELECT folder, filename, mime_type, content FROM uploaded_files WHERE folder IN (${folderPh}) AND filename IN (${namePh}) LIMIT 1`,
        [...folders, ...nameVariants]
      );
      if (row?.content) {
        const buf = Buffer.isBuffer(row.content) ? row.content : Buffer.from(row.content);
        const rowMime = row.mime_type || '';
        return sendBinaryAsset(res, buf, {
          contentType:
            rowMime && rowMime !== 'application/octet-stream'
              ? rowMime
              : guessMimeType(row.filename || safeName),
          cacheControl,
          storage: 'mysql',
        });
      }
    }
  } catch (err) {
    console.warn('[Upload Read Warning]', err?.message || err);
  }

  if (fallbackFlag) {
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'no-cache, max-age=0');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    return res.send(TRANSPARENT_PIXEL_PNG);
  }
  return res.status(404).json({ message: 'File not found.' });
}

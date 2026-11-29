import crypto from 'node:crypto';
import path from 'node:path';

const VIDEO_EXT_RE = /\.(mp4|m3u8|mkv|webm|mov|avi|m4v)$/i;

const VIDEO_MIME_BY_EXT = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.ts': 'video/mp2t',
  '.m4s': 'video/iso.segment',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime',
  '.avi': 'video/x-msvideo',
};

export function guessVideoMimeType(filePath = '') {
  const clean = String(filePath || '').split('?')[0];
  const ext = path.extname(clean).toLowerCase();
  return VIDEO_MIME_BY_EXT[ext] || 'application/octet-stream';
}

export function sanitizeServePath(rawPath = '') {
  let decoded = String(rawPath || '').trim();
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // keep raw if malformed percent encoding
  }
  decoded = decoded.replace(/\\/g, '/').replace(/^\/+/, '');
  if (decoded.startsWith('storage/')) {
    decoded = decoded.slice('storage/'.length);
  }
  if (!decoded || decoded.includes('\0') || decoded.split('/').some((seg) => seg === '..' || seg === '.')) {
    return null;
  }
  return decoded;
}

export function buildAppServeUrl(baseUrl, key) {
  const base = String(baseUrl || '').trim().replace(/\/+$/, '');
  const cleanKey = encodeS3Key(key);
  return base ? `${base}/api/video/serve/${cleanKey}` : `/api/video/serve/${cleanKey}`;
}

export function buildR2VideoServeCandidates(serveKey, { isReelVideo = false } = {}) {
  const clean = String(serveKey || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean) return [];

  const list = [];
  const push = (...vals) => {
    for (const val of vals) {
      const k = String(val || '').replace(/^\/+/, '');
      if (k && !list.includes(k)) list.push(k);
    }
  };
  const baseName = path.posix.basename(clean);

  if (isReelVideo) {
    if (clean.startsWith('videos/reels/') || clean.startsWith('reels/')) push(clean);
    push(`videos/reels/${clean}`, `reels_videos/${clean}`, `reels/${clean}`, clean);
    if (baseName && baseName !== clean) {
      push(`videos/reels/${baseName}`, `reels_videos/${baseName}`, `reels/${baseName}`);
    }
    return list;
  }

  push(clean);
  const slashIdx = clean.indexOf('/');
  if (slashIdx > 0) {
    const prefix = clean.slice(0, slashIdx).toLowerCase();
    const rest = clean.slice(slashIdx + 1);
    if (['movies', 'series', 'animes'].includes(prefix) && rest) {
      push(rest);
    }
  } else {
    push(`movies/${clean}`, `series/${clean}`, `animes/${clean}`, `videos/${clean}`, `videos/uploads/${clean}`);
  }
  if (baseName && baseName !== clean && !clean.startsWith('videos/')) {
    push(`videos/${baseName}`);
  }
  return list;
}

function hmacSha256(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function md5Base64(data) {
  return crypto.createHash('md5').update(data).digest('base64');
}

function rfc3986Encode(str) {
  return encodeURIComponent(String(str)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function encodeS3Key(key) {
  return String(key || '')
    .replace(/^\/+/, '')
    .split('/')
    .filter((seg) => seg.length > 0)
    .map(rfc3986Encode)
    .join('/');
}

export function getR2Config(settings = null) {
  if (!settings) return { enabled: false };
  const enabled = Boolean(Number(settings.r2_storage || 0));
  const accessKeyId = String(settings.r2_access_key_id || '').trim();
  const secretAccessKey = String(settings.r2_secret_access_key || '').trim();
  const bucket = String(settings.r2_bucket || '').trim();
  const rawEndpoint = String(settings.r2_endpoint || '').trim().replace(/\/+$/, '');
  const publicUrl = String(settings.r2_public_url || '').trim().replace(/\/+$/, '');

  let endpointOrigin = '';
  if (rawEndpoint) {
    try {
      const parsed = new URL(rawEndpoint);
      const cleanPath = parsed.pathname.replace(/\/+$/, '');
      if (bucket && cleanPath === `/${bucket}`) {
        endpointOrigin = parsed.origin;
      } else {
        endpointOrigin = `${parsed.origin}${cleanPath}`;
      }
    } catch {
      endpointOrigin = rawEndpoint;
    }
  }

  return {
    enabled: Boolean(enabled && accessKeyId && secretAccessKey && bucket && endpointOrigin),
    r2_storage: enabled,
    accessKeyId,
    secretAccessKey,
    bucket,
    endpoint: endpointOrigin.replace(/\/+$/, ''),
    publicUrl,
  };
}

export function isR2Configured(settings = null) {
  return getR2Config(settings).enabled;
}

export function sanitizeVideoFilename(originalName) {
  const base = path.basename(String(originalName || 'video.mp4'));
  const ext = path.extname(base).toLowerCase();
  const stem = ext ? base.slice(0, -ext.length) : base;
  const safeStem = stem
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  const safeExt = ext && /^\.[a-z0-9]{1,8}$/.test(ext) ? ext : '.mp4';
  return `${safeStem || `video_${Date.now()}`}${safeExt}`;
}

export function getDirectoryForMediaType(type = 'movie') {
  const t = String(type || '').toLowerCase();
  if (t === 'anime' || t === 'anime_episode') return 'animes/originals';
  if (t === 'serie' || t === 'series' || t === 'episode') return 'series/originals';
  if (t === 'upload' || t === 'general') return 'videos/uploads';
  return 'movies/originals';
}

export function buildR2ObjectKey(type, originalName) {
  const dir = getDirectoryForMediaType(type);
  const safe = sanitizeVideoFilename(originalName);
  const uid = crypto.randomUUID();
  return `${dir}/${uid}_${safe}`;
}

export function buildR2DeliveryUrl(cfg, key, settings = null) {
  const cleanKey = encodeS3Key(key);
  if (Number(settings?.cdn_enabled || 0) === 1 && settings?.cdn_base_url) {
    const cdn = String(settings.cdn_base_url).trim().replace(/\/+$/, '');
    if (/^https?:\/\//i.test(cdn)) {
      return `${cdn}/${cleanKey}`;
    }
  }
  const base = String(cfg?.publicUrl || '').replace(/\/+$/, '');
  return base ? `${base}/${cleanKey}` : cleanKey;
}

export const MEDIA_R2_PREFIX_MAP = {
  movies: 'movies',
  featured: 'movies',
  top10: 'movies',
  series: 'series',
  animes: 'animes',
  mangas: 'animes',
  livetv: 'livetv',
  casts: 'casts',
  networks: 'casts',
  languages: 'languages',
  avatars: 'avatars',
  upcoming: 'upcoming',
  previews: 'previews',
  preview: 'previews',
  reels: 'videos/reels',
  reels_videos: 'videos/reels',
  reels_thumbs: 'videos/reels/thumbnails',
  subtitles: 'substitles',
  substitles: 'substitles',
  offline_payments: 'offline_payments',
  offline_proofs: 'offline_payments',
  credit_proofs: 'credit_payments',
  credit_payments: 'credit_payments',
  m3u: 'm3u',
  apk: 'apk',
  firebase: 'firebase',
};

const BRANDING_EXT_FALLBACKS = ['.svg', '.png', '.jpg', '.jpeg', '.webp'];

function buildBrandingSlotKey(cleanName, fallbackFolder = 'images/public') {
  const lower = cleanName.toLowerCase();
  const ext = path.posix.extname(cleanName) || '.png';
  if (/^logo(\.[^.]+)?$/i.test(lower)) return `logo/logo${ext.toLowerCase()}`;
  if (/^minilogo(\.[^.]+)?$/i.test(lower)) return `miniLogo/miniLogo${ext.toLowerCase()}`;
  if (/^minimizedlogo(\.[^.]+)?$/i.test(lower)) return `minimizedLogo/minimizedLogo${ext.toLowerCase()}`;
  if (/^mediahome(\.[^.]+)?$/i.test(lower)) return `mediahome/mediahome${ext.toLowerCase()}`;
  if (/^notificationicon(\.[^.]+)?$/i.test(lower)) return `notificationIcon/notificationIcon${ext.toLowerCase()}`;
  if (/^episode(\.[^.]+)?$/i.test(lower)) return `images/episode/episode${ext.toLowerCase()}`;
  if (/^splash/i.test(lower) || fallbackFolder === 'splash') return `images/splash/${cleanName}`;
  if (/^(custombanner|banner)/i.test(lower) || fallbackFolder === 'custombanner') {
    return `images/custombanner/${cleanName}`;
  }
  return `images/public/${cleanName}`;
}

export function getR2MediaKey(subDir, filename) {
  const folder = String(subDir || 'misc')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .toLowerCase();
  const cleanName = path.posix.basename(String(filename || 'file').replace(/\\/g, '/').split('?')[0]);

  if (
    folder === 'branding' ||
    folder === 'public' ||
    folder === 'splash' ||
    folder === 'custombanner' ||
    folder === 'episode' ||
    folder === 'mediahome' ||
    folder === 'images'
  ) {
    return buildBrandingSlotKey(cleanName, folder);
  }

  const prefix = MEDIA_R2_PREFIX_MAP[folder] || folder || 'misc';
  return `${prefix}/${cleanName}`;
}

export function getR2CandidateMediaKeys(subDir, rawFilename, cfg = null) {
  const raw = String(rawFilename || '').trim();
  if (!raw) return [];

  const folder = String(subDir || 'misc')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .toLowerCase();
  const cleanName = path.posix.basename(raw.replace(/\\/g, '/').split('?')[0]);
  const keys = [];
  const push = (k) => {
    const clean = String(k || '').replace(/^\/+/, '');
    if (clean && !keys.includes(clean)) keys.push(clean);
  };

  // Extract subpath if DB holds a full R2 URL or multi-segment relative key (e.g. from production panel)
  const extracted = extractR2Key(raw, cfg);
  if (extracted && extracted.includes('/') && !/^api\//i.test(extracted)) {
    push(extracted);
  } else if (!/^https?:\/\//i.test(raw) && raw.includes('/')) {
    const cleanRel = raw.replace(/^\/+/, '');
    if (!/^api\//i.test(cleanRel)) push(cleanRel);
  }

  push(getR2MediaKey(folder, cleanName));

  // Production branding & avatar extension variants
  const stem = path.posix.basename(cleanName, path.posix.extname(cleanName)).toLowerCase();
  if (
    folder === 'branding' ||
    folder === 'public' ||
    folder === 'splash' ||
    folder === 'custombanner' ||
    folder === 'episode' ||
    folder === 'mediahome' ||
    folder === 'images'
  ) {
    if (stem === 'logo') BRANDING_EXT_FALLBACKS.forEach((ext) => push(`logo/logo${ext}`));
    if (stem === 'minilogo') BRANDING_EXT_FALLBACKS.forEach((ext) => push(`miniLogo/miniLogo${ext}`));
    if (stem === 'minimizedlogo') BRANDING_EXT_FALLBACKS.forEach((ext) => push(`minimizedLogo/minimizedLogo${ext}`));
    if (stem === 'mediahome') BRANDING_EXT_FALLBACKS.forEach((ext) => push(`mediahome/mediahome${ext}`));
    if (stem === 'notificationicon') BRANDING_EXT_FALLBACKS.forEach((ext) => push(`notificationIcon/notificationIcon${ext}`));
    if (stem === 'episode') BRANDING_EXT_FALLBACKS.forEach((ext) => push(`images/episode/episode${ext}`));
    if (stem === 'splash' || folder === 'splash') {
      push(`images/splash/${cleanName}`);
      BRANDING_EXT_FALLBACKS.forEach((ext) => push(`images/splash/splash${ext}`));
    }
    if (stem === 'banner' || stem === 'custombanner' || folder === 'custombanner') {
      push(`images/custombanner/${cleanName}`);
      BRANDING_EXT_FALLBACKS.forEach((ext) => push(`images/custombanner/custombanner${ext}`));
    }
    push(`images/public/${cleanName}`);
    push(`public/${cleanName}`);
    push(cleanName);
  }

  if (folder === 'avatars' && stem === 'default') {
    BRANDING_EXT_FALLBACKS.forEach((ext) => push(`users/users${ext}`));
  }

  // Legacy flat / alternate folder fallbacks
  push(`${folder}/${cleanName}`);
  if (folder === 'featured' || folder === 'top10') push(`movies/${cleanName}`);
  if (folder === 'movies') {
    push(`featured/${cleanName}`);
    push(`top10/${cleanName}`);
  }
  if (folder === 'mangas') push(`animes/${cleanName}`);
  if (folder === 'animes') push(`mangas/${cleanName}`);
  if (folder === 'subtitles') push(`subtitles/${cleanName}`);
  if (folder === 'substitles') push(`subtitles/${cleanName}`);
  if (folder === 'reels' || folder === 'reels_videos') {
    push(`videos/reels/${cleanName}`);
    push(`reels_videos/${cleanName}`);
    push(`reels/${cleanName}`);
  }
  if (folder === 'reels_thumbs') {
    push(`videos/reels/thumbnails/${cleanName}`);
    push(`reels_thumbs/${cleanName}`);
  }
  if (folder === 'offline_proofs' || folder === 'offline_payments') {
    push(`offline_payments/${cleanName}`);
    push(`offline_proofs/${cleanName}`);
  }
  if (folder === 'credit_proofs' || folder === 'credit_payments') {
    push(`credit_payments/${cleanName}`);
    push(`offline_payments/${cleanName}`);
    push(`credit_proofs/${cleanName}`);
  }

  return keys;
}

export function extractR2Key(value, cfg = null) {
  const raw = String(value || '').trim();
  if (!raw) return null;

  if (!/^https?:\/\//i.test(raw)) {
    const stripped = raw.replace(/^\/+/, '');
    if (cfg?.bucket && stripped.startsWith(`${cfg.bucket}/`)) {
      return stripped.slice(cfg.bucket.length + 1);
    }
    return stripped || null;
  }

  try {
    const parsed = new URL(raw);
    let p = decodeURIComponent(parsed.pathname).replace(/^\/+/, '');
    if (p.startsWith('api/video/serve/')) {
      p = p.slice('api/video/serve/'.length);
    } else if (p.startsWith('api/stream/')) {
      p = p.slice('api/stream/'.length);
    }
    if (cfg?.bucket && p.startsWith(`${cfg.bucket}/`)) {
      p = p.slice(cfg.bucket.length + 1);
    }
    return p || null;
  } catch {
    return null;
  }
}

function getSigV4Dates(date = new Date()) {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return {
    amzDate: iso,
    dateStamp: iso.slice(0, 8),
  };
}

function deriveSigningKey(secretAccessKey, dateStamp, region = 'auto', service = 's3') {
  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  return hmacSha256(kService, 'aws4_request');
}

function canonicalQueryString(params) {
  return Object.keys(params)
    .sort()
    .map((k) => `${rfc3986Encode(k)}=${rfc3986Encode(params[k])}`)
    .join('&');
}

function buildPathStyleUrl(cfg, key = '') {
  const endpointUrl = new URL(cfg.endpoint);
  const basePath = endpointUrl.pathname.replace(/\/+$/, '');
  const encodedKey = key ? encodeS3Key(key) : '';
  const canonicalUri = encodedKey ? `${basePath}/${cfg.bucket}/${encodedKey}` : `${basePath}/${cfg.bucket}`;
  return {
    endpointUrl,
    canonicalUri,
    fullUrl: `${endpointUrl.origin}${canonicalUri}`,
  };
}

function presignS3Url(cfg, { method = 'PUT', key, queryParams = {}, expiresSeconds = 3600 } = {}) {
  if (!cfg?.enabled) {
    throw new Error('Cloudflare R2 storage is not configured in Settings.');
  }
  const region = 'auto';
  const service = 's3';
  const { amzDate, dateStamp } = getSigV4Dates();
  const ttl = Math.max(60, Math.min(86400, Number(expiresSeconds || 3600)));
  const { endpointUrl, canonicalUri, fullUrl } = buildPathStyleUrl(cfg, key);
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;

  const allQuery = {
    ...queryParams,
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${cfg.accessKeyId}/${credentialScope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(ttl),
    'X-Amz-SignedHeaders': 'host',
  };
  const qs = canonicalQueryString(allQuery);
  const canonicalHeaders = `host:${endpointUrl.host}\n`;
  const canonicalRequest = [
    method.toUpperCase(),
    canonicalUri,
    qs,
    canonicalHeaders,
    'host',
    'UNSIGNED-PAYLOAD',
  ].join('\n');
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, sha256Hex(canonicalRequest)].join('\n');
  const signature = crypto
    .createHmac('sha256', deriveSigningKey(cfg.secretAccessKey, dateStamp, region, service))
    .update(stringToSign)
    .digest('hex');

  return `${fullUrl}?${qs}&X-Amz-Signature=${signature}`;
}

/**
 * Generates an AWS S3 SigV4 presigned PUT URL for direct browser-to-R2 uploads
 * without passing multi-hundred-MB payloads through Cloudflare Workers.
 */
export function presignPutObject(cfg, { key, expiresSeconds = 3600 } = {}) {
  return presignS3Url(cfg, { method: 'PUT', key, expiresSeconds });
}

export function presignGetObject(
  cfg,
  { key, method = 'GET', responseContentType = '', expiresSeconds = 3600 } = {}
) {
  const normalizedMethod = method === 'HEAD' ? 'HEAD' : 'GET';
  const queryParams = {};
  if (normalizedMethod === 'GET' && responseContentType) {
    queryParams['response-content-type'] = responseContentType;
  }
  return presignS3Url(cfg, { method: normalizedMethod, key, queryParams, expiresSeconds });
}

export async function headObjectR2(cfg, key) {
  const url = presignGetObject(cfg, { key, method: 'HEAD', expiresSeconds: 300 });
  const res = await fetch(url, { method: 'HEAD' });
  return {
    exists: res.status === 200,
    status: res.status,
    contentLength: Number(res.headers.get('content-length') || 0),
    contentType: res.headers.get('content-type') || '',
    etag: res.headers.get('etag') || '',
    lastModified: res.headers.get('last-modified') || '',
  };
}

export async function getObjectR2(cfg, key, { headers = {}, responseContentType = '', expiresSeconds = 300 } = {}) {
  const url = presignGetObject(cfg, { key, method: 'GET', responseContentType, expiresSeconds });
  const res = await fetch(url, { method: 'GET', headers });
  return {
    exists: res.status === 200 || res.status === 206,
    status: res.status,
    response: res,
  };
}

export function presignUploadPart(cfg, { key, uploadId, partNumber, expiresSeconds = 7200 } = {}) {
  return presignS3Url(cfg, {
    method: 'PUT',
    key,
    queryParams: {
      partNumber: String(partNumber),
      uploadId: String(uploadId),
    },
    expiresSeconds,
  });
}

async function signedS3Fetch(
  cfg,
  { method = 'GET', key = '', query = {}, body = null, headers = {} } = {}
) {
  if (!cfg?.enabled) {
    throw new Error('Cloudflare R2 storage is not configured in Settings.');
  }
  const region = 'auto';
  const service = 's3';
  const { amzDate, dateStamp } = getSigV4Dates();
  const { endpointUrl, canonicalUri, fullUrl } = buildPathStyleUrl(cfg, key);
  const payload = body === null || body === undefined ? Buffer.alloc(0) : Buffer.isBuffer(body) ? body : Buffer.from(body);
  const payloadHash = sha256Hex(payload);
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;

  const headerMap = {
    host: endpointUrl.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  const outgoingHeaders = {};
  for (const [k, v] of Object.entries(headers || {})) {
    if (v === undefined || v === null || v === '') continue;
    const lk = k.toLowerCase();
    outgoingHeaders[lk] = String(v).trim();
    if (lk === 'content-md5' || lk === 'content-type') {
      headerMap[lk] = String(v).trim();
    }
  }

  const signedHeaderNames = Object.keys(headerMap).sort();
  const canonicalHeaders = signedHeaderNames.map((k) => `${k}:${headerMap[k]}\n`).join('');
  const signedHeadersStr = signedHeaderNames.join(';');
  const qs = canonicalQueryString(query || {});
  const canonicalRequest = [
    method.toUpperCase(),
    canonicalUri,
    qs,
    canonicalHeaders,
    signedHeadersStr,
    payloadHash,
  ].join('\n');

  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, sha256Hex(canonicalRequest)].join('\n');
  const signature = crypto
    .createHmac('sha256', deriveSigningKey(cfg.secretAccessKey, dateStamp, region, service))
    .update(stringToSign)
    .digest('hex');

  const requestUrl = qs ? `${fullUrl}?${qs}` : fullUrl;
  const authHeader = `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeadersStr}, Signature=${signature}`;

  const fetchHeaders = {
    ...outgoingHeaders,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    Authorization: authHeader,
  };

  const response = await fetch(requestUrl, {
    method: method.toUpperCase(),
    headers: fetchHeaders,
    body: method === 'GET' || method === 'HEAD' || method === 'DELETE' ? undefined : payload,
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`Cloudflare R2 S3 ${method} failed (${response.status}): ${errText.slice(0, 300)}`);
  }
  return response;
}

export async function putObjectR2(cfg, { key, buffer, contentType = 'video/mp4', cacheControl = 'public, max-age=31536000, immutable' }) {
  return signedS3Fetch(cfg, {
    method: 'PUT',
    key,
    body: buffer,
    headers: {
      'Content-Type': contentType,
      'Cache-Control': cacheControl,
    },
  });
}

export async function deleteObjectR2(cfg, key) {
  if (!key) return false;
  await signedS3Fetch(cfg, {
    method: 'DELETE',
    key,
  });
  return true;
}

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function extractXmlTag(block, tag) {
  const m = block.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  return m ? decodeXmlEntities(m[1].trim()) : '';
}

export async function listObjectsR2(cfg, { prefix = '', maxKeys = 500, videosOnly = true } = {}) {
  const targetLimit = Math.max(1, Number(maxKeys || 500));
  const pageSize = Math.min(1000, targetLimit);
  const items = [];
  let continuationToken = '';
  let truncated = false;
  let pages = 0;

  while (items.length < targetLimit && pages < 20) {
    pages += 1;
    const query = {
      'list-type': '2',
      'max-keys': String(pageSize),
    };
    if (prefix) query.prefix = prefix;
    if (continuationToken) query['continuation-token'] = continuationToken;

    const response = await signedS3Fetch(cfg, { method: 'GET', query });
    const xml = await response.text();
    for (const match of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/gi)) {
      const block = match[1];
      const key = extractXmlTag(block, 'Key');
      if (!key) continue;
      if (videosOnly && !VIDEO_EXT_RE.test(key)) continue;
      const size = Number(extractXmlTag(block, 'Size') || 0);
      const lastModified = extractXmlTag(block, 'LastModified') || null;
      items.push({ key, size, lastModified });
      if (items.length >= targetLimit) break;
    }

    const isTruncated = extractXmlTag(xml, 'IsTruncated').toLowerCase() === 'true';
    const nextToken = extractXmlTag(xml, 'NextContinuationToken');
    if (isTruncated && nextToken && items.length < targetLimit) {
      continuationToken = nextToken;
    } else {
      truncated = isTruncated;
      break;
    }
  }

  items.truncated = truncated;
  return items;
}

export async function putBucketCorsR2(cfg, _allowedOrigins = []) {
  const xmlBody = [
    '<CORSConfiguration>',
    '  <CORSRule>',
    '    <AllowedOrigin>*</AllowedOrigin>',
    '    <AllowedMethod>GET</AllowedMethod>',
    '    <AllowedMethod>PUT</AllowedMethod>',
    '    <AllowedMethod>POST</AllowedMethod>',
    '    <AllowedMethod>DELETE</AllowedMethod>',
    '    <AllowedMethod>HEAD</AllowedMethod>',
    '    <AllowedHeader>*</AllowedHeader>',
    '    <ExposeHeader>ETag</ExposeHeader>',
    '    <MaxAgeSeconds>3600</MaxAgeSeconds>',
    '  </CORSRule>',
    '</CORSConfiguration>',
  ].join('\n');

  const buf = Buffer.from(xmlBody, 'utf8');
  return signedS3Fetch(cfg, {
    method: 'PUT',
    query: { cors: '' },
    body: buf,
    headers: {
      'Content-Type': 'application/xml',
      'Content-MD5': md5Base64(buf),
    },
  });
}

export async function createMultipartUploadR2(
  cfg,
  { key, contentType = 'video/mp4', cacheControl = 'public, max-age=31536000, immutable' }
) {
  const response = await signedS3Fetch(cfg, {
    method: 'POST',
    key,
    query: { uploads: '' },
    body: Buffer.alloc(0),
    headers: {
      'Content-Type': contentType,
      'Cache-Control': cacheControl,
    },
  });
  const xml = await response.text();
  const uploadId = extractXmlTag(xml, 'UploadId');
  if (!uploadId) {
    throw new Error('Cloudflare R2 did not return an UploadId for multipart upload.');
  }
  return uploadId;
}

export async function completeMultipartUploadR2(cfg, { key, uploadId, parts = [] }) {
  if (!uploadId || !Array.isArray(parts) || parts.length === 0) {
    throw new Error('uploadId and uploaded parts are required to complete multipart upload.');
  }
  const sorted = [...parts].sort((a, b) => Number(a.partNumber) - Number(b.partNumber));
  const partTags = sorted
    .map((p) => {
      const num = Number(p.partNumber);
      const rawEtag = String(p.etag || '').trim().replace(/^"+|"+$/g, '');
      if (!num || !rawEtag) {
        throw new Error(`Missing ETag for uploaded part ${num || '?'}. Ensure R2 CORS exposes the ETag header.`);
      }
      return `<Part><PartNumber>${num}</PartNumber><ETag>"${rawEtag}"</ETag></Part>`;
    })
    .join('');

  const xmlBody = `<CompleteMultipartUpload>${partTags}</CompleteMultipartUpload>`;
  await signedS3Fetch(cfg, {
    method: 'POST',
    key,
    query: { uploadId: String(uploadId) },
    body: Buffer.from(xmlBody, 'utf8'),
    headers: {
      'Content-Type': 'application/xml',
    },
  });
  return true;
}

export async function abortMultipartUploadR2(cfg, { key, uploadId }) {
  if (!key || !uploadId) return false;
  await signedS3Fetch(cfg, {
    method: 'DELETE',
    key,
    query: { uploadId: String(uploadId) },
  });
  return true;
}

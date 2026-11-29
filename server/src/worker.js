import { httpServerHandler } from 'cloudflare:node';
import path from 'node:path';
import { buildApp } from './app.js';
import { getCachedKvDbConfig, setCachedKvDbConfig, setRuntimeDbDefaults } from './config/env.js';
import { isBackendPath, isSpaPageRequest, isStaticAssetPath } from './config/spaRoutes.js';
import { queryOne, runWithRequestDb } from './db/mysql.js';
import { getUserWithPermissions } from './middleware/auth.js';
import { verifyAuthToken } from './services/crypto.js';
import {
  buildR2VideoServeCandidates,
  getR2Config,
  guessVideoMimeType,
  presignGetObject,
  presignUploadPart,
  sanitizeServePath,
} from './services/r2.js';

const app = buildApp();
const server = app.listen(8787);
const nodeHandler = httpServerHandler(server);

async function serveSpaIndex(request, env) {
  const url = new URL('/', request.url);
  return env.ASSETS.fetch(
    new Request(url.toString(), {
      method: request.method === 'HEAD' ? 'HEAD' : 'GET',
      headers: request.headers,
    })
  );
}

function extractWorkerAuthToken(request) {
  const auth = request.headers.get('authorization') || '';
  if (auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  const cookieHeader = request.headers.get('cookie') || '';
  for (const part of cookieHeader.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === 'easyplex_token') {
      try {
        return decodeURIComponent(rest.join('='));
      } catch {
        return rest.join('=');
      }
    }
  }
  return null;
}

function jsonRes(status, data) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function addVideoCorsHeaders(headers) {
  headers.set('Access-Control-Allow-Origin', '*');
  headers.set('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'Range, Content-Type, Accept');
  headers.set('Access-Control-Expose-Headers', 'Accept-Ranges, Content-Length, Content-Range, Content-Type');
}

/**
 * Streams an S3 Multipart part directly from the incoming browser Request body
 * to Cloudflare R2 without buffering in Worker memory or requiring R2 bucket CORS.
 */
async function handleWorkerR2MultipartProxy(request, url) {
  const settings = await queryOne('SELECT * FROM settings ORDER BY id ASC LIMIT 1');
  if (settings) {
    setRuntimeDbDefaults({
      jwt_secret: settings.jwt_secret,
      app_name: settings.app_name,
      url: settings.url,
    });
  }

  const token = extractWorkerAuthToken(request);
  const payload = token ? verifyAuthToken(token) : null;
  const user = payload?.sub ? await getUserWithPermissions(payload.sub) : null;
  if (!user || Number(user.active) !== 1) {
    return jsonRes(401, { status: 401, message: 'Session expired. Please sign in again.' });
  }
  const hasPerm =
    user.is_admin ||
    (user.is_moderator && Array.isArray(user.permissions) && user.permissions.includes('video_conversion.create'));
  if (!hasPerm) {
    return jsonRes(403, { status: 403, message: 'Missing required permission: video_conversion.create' });
  }

  const key = String(url.searchParams.get('key') || '').trim().replace(/^\/+/, '');
  const uploadId = String(url.searchParams.get('uploadId') || '').trim();
  const partNumber = Number(url.searchParams.get('partNumber') || 0);
  if (!key || !uploadId || !Number.isInteger(partNumber) || partNumber < 1) {
    return jsonRes(400, { status: 400, message: 'key, uploadId, and valid partNumber are required.' });
  }

  const r2Cfg = getR2Config(settings);
  if (!r2Cfg.enabled) {
    return jsonRes(422, { status: 422, message: 'Cloudflare R2 is not configured in Settings.' });
  }

  const presignedUrl = presignUploadPart(r2Cfg, { key, uploadId, partNumber, expiresSeconds: 3600 });
  const contentLength = request.headers.get('content-length');
  const putHeaders = new Headers();
  if (contentLength) {
    putHeaders.set('content-length', contentLength);
  }

  const r2Res = await fetch(presignedUrl, {
    method: 'PUT',
    headers: putHeaders,
    body: request.body,
  });

  if (!r2Res.ok) {
    const errText = await r2Res.text().catch(() => '');
    return jsonRes(502, {
      status: 502,
      message: `R2 chunk upload failed (${r2Res.status}): ${errText.slice(0, 250)}`,
    });
  }

  const etag = r2Res.headers.get('etag') || r2Res.headers.get('ETag') || '';
  return jsonRes(200, {
    status: 200,
    partNumber,
    etag,
  });
}

/**
 * Streams video files from Cloudflare R2 (or STORAGE_BUCKET) via /api/video/serve/* and /api/stream/*
 * with native HTTP 206 Range seeking and zero Worker memory buffering.
 */
async function handleWorkerServeVideo(request, env, url, ctx, nodeFallback) {
  if (request.method === 'OPTIONS') {
    const headers = new Headers();
    addVideoCorsHeaders(headers);
    return new Response(null, { status: 204, headers });
  }

  const isReelVideo = url.pathname.startsWith('/api/reels/video/');
  const rawPart = url.pathname.replace(/^\/api\/(?:video\/serve|stream|reels\/video|video)\/?/, '');
  const serveKey = sanitizeServePath(rawPart);
  if (!serveKey) {
    return jsonRes(404, { message: 'Video file not found.' });
  }

  const rangeHeader = request.headers.get('range');
  const method = request.method === 'HEAD' ? 'HEAD' : 'GET';
  const guessedMime = guessVideoMimeType(serveKey);
  const isPlaylist = serveKey.toLowerCase().endsWith('.m3u8');

  const settings = await queryOne('SELECT * FROM settings ORDER BY id ASC LIMIT 1').catch(() => null);
  const r2Cfg = getR2Config(settings);

  const candidates = buildR2VideoServeCandidates(serveKey, { isReelVideo });

  if (r2Cfg.enabled) {

    for (const candidateKey of candidates) {
      const presignedUrl = presignGetObject(r2Cfg, {
        key: candidateKey,
        method,
        responseContentType: guessedMime !== 'application/octet-stream' ? guessedMime : '',
        expiresSeconds: 3600,
      });
      const reqHeaders = new Headers();
      if (rangeHeader && method === 'GET') {
        reqHeaders.set('Range', rangeHeader);
      }
      const r2Res = await fetch(presignedUrl, { method, headers: reqHeaders });
      if (r2Res.status === 200 || r2Res.status === 206 || r2Res.status === 304) {
        const resHeaders = new Headers();
        const r2Mime = r2Res.headers.get('content-type') || '';
        resHeaders.set(
          'Content-Type',
          r2Mime && r2Mime !== 'application/octet-stream' ? r2Mime : guessedMime
        );
        resHeaders.set('Accept-Ranges', r2Res.headers.get('accept-ranges') || 'bytes');
        for (const h of ['content-length', 'content-range', 'etag', 'last-modified']) {
          const val = r2Res.headers.get(h);
          if (val) resHeaders.set(h, val);
        }
        resHeaders.set('Cache-Control', isPlaylist ? 'public, max-age=30' : 'public, max-age=3600');
        addVideoCorsHeaders(resHeaders);

        return new Response(method === 'HEAD' ? null : r2Res.body, {
          status: r2Res.status,
          headers: resHeaders,
        });
      }
    }
  }

  if (env.STORAGE_BUCKET) {
    const bucketCandidates = [serveKey, `videos/${path.posix.basename(serveKey)}`];
    for (const key of bucketCandidates) {
      const obj = await env.STORAGE_BUCKET.get(key, rangeHeader ? { range: request.headers } : undefined);
      if (obj) {
        const resHeaders = new Headers();
        obj.writeHttpMetadata(resHeaders);
        if (!resHeaders.has('content-type') || resHeaders.get('content-type') === 'application/octet-stream') {
          resHeaders.set('Content-Type', guessedMime);
        }
        resHeaders.set('Accept-Ranges', 'bytes');
        resHeaders.set('Cache-Control', isPlaylist ? 'public, max-age=30' : 'public, max-age=3600');
        addVideoCorsHeaders(resHeaders);
        if (obj.range && typeof obj.range.offset === 'number' && typeof obj.range.length === 'number') {
          const end = obj.range.offset + obj.range.length - 1;
          resHeaders.set('Content-Range', `bytes ${obj.range.offset}-${end}/${obj.size}`);
          resHeaders.set('Content-Length', String(obj.range.length));
          return new Response(method === 'HEAD' ? null : obj.body, { status: 206, headers: resHeaders });
        }
        resHeaders.set('Content-Length', String(obj.size));
        return new Response(method === 'HEAD' ? null : obj.body, { status: 200, headers: resHeaders });
      }
    }
  }

  return nodeFallback(request, env, ctx);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (env.ASSETS) {
      if (isSpaPageRequest(request.method, pathname)) {
        return serveSpaIndex(request, env);
      }
      if (!isBackendPath(pathname) && isStaticAssetPath(pathname)) {
        const assetRes = await env.ASSETS.fetch(request);
        if (assetRes.status !== 404) return assetRes;
      }
      if (
        (request.method === 'GET' || request.method === 'HEAD') &&
        !isBackendPath(pathname)
      ) {
        const assetRes = await env.ASSETS.fetch(request);
        if (assetRes.status !== 404) return assetRes;
        return serveSpaIndex(request, env);
      }
    }

    let kvDbConfig = null;
    if (env.CONFIG_KV && !env.HYPERDRIVE) {
      const cached = getCachedKvDbConfig();
      if (cached) {
        kvDbConfig = cached.value;
      } else {
        try {
          kvDbConfig = await env.CONFIG_KV.get('mysql_config', 'json');
          setCachedKvDbConfig(kvDbConfig || null);
        } catch {
          kvDbConfig = null;
        }
      }
    }

    if (request.method === 'PUT' && pathname === '/admin/video/r2/multipart/upload-part') {
      return runWithRequestDb(env, () => handleWorkerR2MultipartProxy(request, url), kvDbConfig);
    }

    if (
      (request.method === 'GET' || request.method === 'HEAD' || request.method === 'OPTIONS') &&
      (pathname.startsWith('/api/video/serve/') ||
        pathname.startsWith('/api/video/') ||
        pathname.startsWith('/api/stream/') ||
        pathname.startsWith('/api/reels/video/'))
    ) {
      return runWithRequestDb(
        env,
        () => handleWorkerServeVideo(request, env, url, ctx, (req, e, c) => nodeHandler.fetch(req, e, c)),
        kvDbConfig
      );
    }

    return runWithRequestDb(env, () => nodeHandler.fetch(request, env, ctx), kvDbConfig);
  },
};

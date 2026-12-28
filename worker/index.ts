import { canonicalJson, hashClientIp, utcDay } from './crypto.ts';
import type { Env } from './env.ts';
import { jsonResponse, newRequestId, problemResponse, withSecurityHeaders } from './http.ts';

export { CensusStore } from './census-store.ts';

const MAX_BODY_BYTES = 16 * 1024;
const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

type CorsKind = 'public' | 'private';

function isAllowedOrigin(origin: string, requestOrigin: string, env: Env): boolean {
  if (origin === requestOrigin) return true;
  const allowlist = (env.CORS_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  return allowlist.includes(origin);
}

function appendVary(headers: Headers, value: string): void {
  const current = headers.get('Vary');
  if (!current) {
    headers.set('Vary', value);
    return;
  }
  const parts = current.split(',').map((part) => part.trim().toLowerCase());
  if (!parts.includes(value.toLowerCase())) headers.set('Vary', `${current}, ${value}`);
}

function finalizeApiResponse(
  response: Response,
  request: Request,
  url: URL,
  env: Env,
  requestId: string,
  kind: CorsKind,
): Response {
  const headers = new Headers(response.headers);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('Strict-Transport-Security', 'max-age=31536000');
  headers.set('X-Request-Id', requestId);
  headers.delete('Access-Control-Allow-Credentials');
  headers.delete('Access-Control-Allow-Origin');
  if (kind === 'public') {
    headers.set('Access-Control-Allow-Origin', '*');
  } else {
    const origin = request.headers.get('Origin');
    if (origin && isAllowedOrigin(origin, url.origin, env)) {
      headers.set('Access-Control-Allow-Origin', origin);
      appendVary(headers, 'Origin');
    }
  }
  const cacheableAdditions =
    kind === 'public' && url.pathname === '/api/v1/additions' && request.method === 'GET' && response.status === 200;
  headers.set('Cache-Control', cacheableAdditions ? 'public, max-age=60' : 'no-store');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function handlePreflight(request: Request, url: URL, env: Env, requestId: string, kind: CorsKind): Response {
  const origin = request.headers.get('Origin');
  const headers = new Headers({ Vary: 'Origin' });
  if (kind === 'public') {
    headers.set('Access-Control-Allow-Origin', '*');
    headers.set('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    headers.set('Access-Control-Allow-Headers', 'Content-Type');
    headers.set('Access-Control-Max-Age', '600');
  } else if (origin && isAllowedOrigin(origin, url.origin, env)) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, Idempotency-Key, X-Receipt-Token');
    headers.set('Access-Control-Max-Age', '600');
  }
  return withSecurityHeaders(new Response(null, { status: 204, headers }), requestId);
}

async function readCappedBody(
  request: Request,
  limit: number,
): Promise<{ tooLarge: boolean; bytes: Uint8Array }> {
  const lengthHeader = request.headers.get('Content-Length');
  if (lengthHeader !== null) {
    const declared = Number(lengthHeader);
    if (Number.isFinite(declared) && declared > limit) {
      try {
        await request.body?.cancel();
      } catch {
        // ignore
      }
      return { tooLarge: true, bytes: new Uint8Array(0) };
    }
  }
  if (!request.body) return { tooLarge: false, bytes: new Uint8Array(0) };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > limit) {
        try {
          await reader.cancel();
        } catch {
          // ignore
        }
        return { tooLarge: true, bytes: new Uint8Array(0) };
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { tooLarge: false, bytes };
}

function mediaType(header: string | null): string {
  if (!header) return '';
  return header.split(';')[0].trim().toLowerCase();
}

function buildForwardRequest(
  request: Request,
  url: URL,
  requestId: string,
  ipHash: string,
  body: string | null,
): Request {
  const headers = new Headers(request.headers);
  for (const key of Array.from(headers.keys())) {
    const lower = key.toLowerCase();
    if (lower.startsWith('x-internal-') || lower === 'x-request-id') headers.delete(key);
  }
  headers.delete('Content-Length');
  headers.delete('Content-Encoding');
  headers.set('X-Internal-Request-Id', requestId);
  headers.set('X-Internal-Client-IP-Hash', ipHash);
  const init: RequestInit = { method: request.method, headers };
  if (body !== null && !['GET', 'HEAD'].includes(request.method.toUpperCase())) {
    init.body = body;
  }
  return new Request(url.toString(), init);
}

function canonicalAdditionsUrl(url: URL): string {
  const canonical = new URL(url.origin + url.pathname);
  const entries = Array.from(url.searchParams.entries()).sort((a, b) => {
    if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
    if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
    return 0;
  });
  for (const [key, value] of entries) canonical.searchParams.append(key, value);
  return canonical.toString();
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const requestId = newRequestId();
    const url = new URL(request.url);
    const path = url.pathname;
    const isPublicPath = path === '/api/v1/health' || path === '/api/v1/additions';
    const kind: CorsKind = isPublicPath ? 'public' : 'private';

    const fail = (status: number, code: string, title: string, detail: string, headers?: Record<string, string>): Response => {
      const response = problemResponse(status, code, title, detail, path, requestId);
      for (const [name, value] of Object.entries(headers ?? {})) response.headers.set(name, value);
      return finalizeApiResponse(response, request, url, env, requestId, kind);
    };

    try {
      if (!path.startsWith('/api/')) {
        const assetResponse = await env.ASSETS.fetch(request);
        return withSecurityHeaders(assetResponse, requestId);
      }

      if (request.method === 'OPTIONS') {
        return handlePreflight(request, url, env, requestId, kind);
      }

      if (path === '/api/v1/health') {
        if (request.method !== 'GET') {
          return fail(405, 'method_not_allowed', 'Método no permitido', 'GET /api/v1/health es el único método admitido.', {
            Allow: 'GET, OPTIONS',
          });
        }
        const response = jsonResponse(
          { status: 'ok', version: '1', time: new Date().toISOString() },
          { headers: { 'Cache-Control': 'no-store' } },
        );
        return finalizeApiResponse(response, request, url, env, requestId, 'public');
      }

      let forwardedBody: string | null = null;
      if (BODY_METHODS.has(request.method.toUpperCase())) {
        const { tooLarge, bytes } = await readCappedBody(request, MAX_BODY_BYTES);
        if (tooLarge) {
          return fail(413, 'payload_too_large', 'Cuerpo demasiado grande', 'El cuerpo supera el máximo de 16 KB.');
        }
        if (bytes.length > 0) {
          if (mediaType(request.headers.get('Content-Type')) !== 'application/json') {
            return fail(
              415,
              'unsupported_media_type',
              'Tipo de contenido no soportado',
              'El cuerpo debe enviarse con Content-Type: application/json.',
            );
          }
          let text: string;
          try {
            text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
          } catch {
            return fail(400, 'invalid_json', 'JSON inválido', 'El cuerpo no es UTF-8 válido.');
          }
          let parsed: unknown;
          try {
            parsed = JSON.parse(text);
          } catch {
            return fail(400, 'invalid_json', 'JSON inválido', 'El cuerpo no es JSON válido.');
          }
          forwardedBody = canonicalJson(parsed);
        }
      }

      const nowMs = Date.now();
      const clientIp = request.headers.get('CF-Connecting-IP') ?? 'unknown';
      const ipHash = await hashClientIp(env.IP_HASH_SECRET, utcDay(nowMs), clientIp);
      const stub = ctx.exports.CensusStore.get(ctx.exports.CensusStore.idFromName('global'));

      if (path === '/api/v1/additions' && request.method === 'GET') {
        const cacheKey = new Request(canonicalAdditionsUrl(url), { method: 'GET' });
        const cached = await caches.default.match(cacheKey);
        if (cached) {
          return finalizeApiResponse(cached, request, url, env, requestId, 'public');
        }
        const forwarded = buildForwardRequest(request, url, requestId, ipHash, null);
        const doResponse = await stub.fetch(forwarded);
        const finalized = finalizeApiResponse(doResponse, request, url, env, requestId, 'public');
        if (doResponse.status === 200) {
          await caches.default.put(cacheKey, finalized.clone());
        }
        return finalized;
      }

      const forwarded = buildForwardRequest(request, url, requestId, ipHash, forwardedBody);
      const doResponse = await stub.fetch(forwarded);
      return finalizeApiResponse(doResponse, request, url, env, requestId, kind);
    } catch (error) {
      console.error('Worker unexpected error', requestId, error instanceof Error ? error.name : 'unknown');
      return fail(500, 'internal_error', 'Error interno', 'Error interno del servidor.');
    }
  },
};

const ERROR_TYPE_BASE = 'https://arboladoabiertobq.wsalas.com/api/v1/errors/';
const PROBLEM_CONTENT_TYPE = 'application/problem+json; charset=utf-8';

export function newRequestId(): string {
  return crypto.randomUUID();
}

export function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  if (!headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json; charset=utf-8');
  }
  return new Response(JSON.stringify(body), { ...init, headers });
}

export function problemResponse(
  status: number,
  code: string,
  title: string,
  detail: string,
  instance: string,
  requestId: string,
  extra?: Record<string, unknown>,
): Response {
  const body = {
    type: `${ERROR_TYPE_BASE}${code}`,
    title,
    status,
    detail,
    instance,
    code,
    request_id: requestId,
    ...extra,
  };
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': PROBLEM_CONTENT_TYPE,
      'Cache-Control': 'no-store',
    },
  });
}

export function withSecurityHeaders(response: Response, requestId: string): Response {
  const headers = new Headers(response.headers);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('Strict-Transport-Security', 'max-age=31536000');
  headers.set('X-Request-Id', requestId);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

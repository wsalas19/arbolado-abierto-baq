import { PanelApiError, problemMessage, type FieldError, type SessionInfo } from './panel-logic';

export * from './panel-logic';

export interface ApiFetchOptions {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  redirectOn401?: boolean;
  signal?: AbortSignal;
}

function parseRetryAfter(response: Response): number | null {
  const raw = response.headers.get('Retry-After') ?? response.headers.get('RateLimit-Reset');
  if (raw === null || raw.trim() === '') return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function errorFromText(status: number, text: string, retryAfter: number | null): PanelApiError {
  let data: Record<string, unknown> | null = null;
  if (text.trim() !== '') {
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        data = parsed as Record<string, unknown>;
      }
    } catch {
      data = null;
    }
  }
  const code = data && typeof data.code === 'string' ? data.code : '';
  const detail = data && typeof data.detail === 'string' ? data.detail : '';
  const errors: FieldError[] =
    data && Array.isArray(data.errors)
      ? (data.errors as unknown[])
          .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
          .map((item) => ({
            field: typeof item.field === 'string' ? item.field : undefined,
            message: typeof item.message === 'string' ? item.message : undefined,
          }))
      : [];
  const message = problemMessage(status, code, detail, retryAfter, errors);
  return new PanelApiError(status, code, message, { detail, errors, retryAfter });
}

export function redirectToLogin(): void {
  if (window.location.pathname.startsWith('/login')) return;
  const path = `${window.location.pathname}${window.location.search}`;
  const allowed = path.startsWith('/review') || path.startsWith('/admin');
  window.location.assign(allowed ? `/login/?next=${encodeURIComponent(path)}` : '/login/');
}

export async function apiFetch<T>(path: string, options: ApiFetchOptions = {}): Promise<T> {
  const method = (options.method ?? 'GET').toUpperCase();
  const headers = new Headers(options.headers);
  headers.set('Accept', 'application/json');
  if (options.body !== undefined) headers.set('Content-Type', 'application/json');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) headers.set('X-Requested-With', 'aabq-panel');
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      credentials: 'same-origin',
      cache: 'no-store',
      signal: options.signal,
    });
  } catch {
    throw new PanelApiError(0, 'network', problemMessage(0, '', '', null));
  }
  let text = '';
  try {
    text = await response.text();
  } catch {
    text = '';
  }
  if (!response.ok) {
    const error = errorFromText(response.status, text, parseRetryAfter(response));
    const shouldRedirect = options.redirectOn401 ?? path !== '/api/v1/session';
    if (response.status === 401 && shouldRedirect) redirectToLogin();
    throw error;
  }
  if (text.trim() === '') return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined as T;
  }
}

export async function getSession(): Promise<SessionInfo | null> {
  try {
    return await apiFetch<SessionInfo>('/api/v1/session', { redirectOn401: false });
  } catch (error) {
    if (error instanceof PanelApiError && error.status === 401) return null;
    throw error;
  }
}

export async function logout(): Promise<void> {
  try {
    await apiFetch<unknown>('/api/v1/session', { method: 'DELETE', redirectOn401: false });
  } catch {
    // La sesión pudo expirar ya; redirigimos igualmente al login.
  }
  window.location.assign('/login/');
}

export async function downloadNdjson(path: string, filename: string): Promise<void> {
  let response: Response;
  try {
    response = await fetch(path, {
      headers: { Accept: 'application/x-ndjson' },
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch {
    throw new PanelApiError(0, 'network', problemMessage(0, '', '', null));
  }
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    const error = errorFromText(response.status, text, parseRetryAfter(response));
    if (response.status === 401) redirectToLogin();
    throw error;
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Elemento #${id} no encontrado`);
  return node as T;
}

type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  options: {
    className?: string;
    text?: string;
    attrs?: Record<string, string | number | boolean | null | undefined>;
    children?: Child[];
  } = {},
  extraChildren?: Child[],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (options.className) node.className = options.className;
  if (options.text !== undefined) node.textContent = options.text;
  if (options.attrs) {
    for (const [name, value] of Object.entries(options.attrs)) {
      if (value === null || value === undefined || value === false) continue;
      if (value === true) node.setAttribute(name, '');
      else node.setAttribute(name, String(value));
    }
  }
  const children = [...(options.children ?? []), ...(extraChildren ?? [])];
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child);
  }
  return node;
}

export function clear(node: HTMLElement): void {
  node.replaceChildren();
}

export function setStatus(node: HTMLElement, message: string, state?: 'ok' | 'error'): void {
  node.textContent = message;
  if (state) node.dataset.state = state;
  else delete node.dataset.state;
}

export function openDialog(dialog: HTMLDialogElement): void {
  if (typeof dialog.showModal === 'function') {
    if (!dialog.open) {
      try {
        dialog.showModal();
        return;
      } catch {
        dialog.setAttribute('open', '');
        return;
      }
    }
    return;
  }
  dialog.setAttribute('open', '');
}

export function closeDialog(dialog: HTMLDialogElement): void {
  if (typeof dialog.close === 'function' && dialog.open) {
    try {
      dialog.close();
      return;
    } catch {
      // fall through
    }
  }
  dialog.removeAttribute('open');
}

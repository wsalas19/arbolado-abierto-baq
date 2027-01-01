import '@fontsource-variable/fraunces';
import '@fontsource-variable/inter';
import './landing.css';
import './panel.css';
import { normalizeInvitationCode, parseInvitationHash } from './aportar-logic';
import { createKeyReveal } from './key-reveal';
import {
  PanelApiError,
  apiFetch,
  byId,
  closeDialog,
  formatDateTime,
  getSession,
  openDialog,
  resolveNextPath,
  type SessionInfo,
} from './panel-common';
import { initTheme } from './theme';

const CLAIM_TIMEOUT_MS = 12000;

const form = byId<HTMLFormElement>('login-form');
const keyInput = byId<HTMLInputElement>('login-key');
const errorNode = byId<HTMLParagraphElement>('login-error');
const submitButton = byId<HTMLButtonElement>('login-submit');

const inviteInput = byId<HTMLInputElement>('invite-code-input');
const inviteError = byId<HTMLParagraphElement>('invite-code-error');
const inviteSubmit = byId<HTMLButtonElement>('invite-code-submit');

const claimDialog = byId<HTMLDialogElement>('claim-dialog');
const claimTitle = byId<HTMLHeadingElement>('claim-title');
const claimMessage = byId<HTMLParagraphElement>('claim-message');
const claimData = byId<HTMLDListElement>('claim-data');
const claimLabel = byId<HTMLElement>('claim-label');
const claimExpires = byId<HTMLElement>('claim-expires');
const claimKeyMasked = byId<HTMLElement>('claim-key-masked');
const claimNote = byId<HTMLParagraphElement>('claim-note');
const claimCopyButton = byId<HTMLButtonElement>('claim-copy-button');
const claimRevealButton = byId<HTMLButtonElement>('claim-reveal-button');
const claimContinueButton = byId<HTMLButtonElement>('claim-continue-button');
const claimRetryButton = byId<HTMLButtonElement>('claim-retry-button');
const claimCloseButton = byId<HTMLButtonElement>('claim-close-button');
const claimRevealInput = byId<HTMLInputElement>('claim-revealed-key');

const claimReveal = createKeyReveal({
  revealedInput: claimRevealInput,
  revealButton: claimRevealButton,
  copyButton: claimCopyButton,
  note: claimNote,
});

const nextParam = new URLSearchParams(window.location.search).get('next');
let submitting = false;

let claimSequence = 0;
let sessionAttempt = 0;
let claimAbort: AbortController | null = null;
let claimTimer: number | undefined;
let pendingKey: string | null = null;
let pendingExchange: Record<string, unknown> | null = null;
let pendingSession: SessionInfo | null = null;
let claimResolve: ((session: SessionInfo | null) => void) | null = null;
let activeClaimToken: string | null = null;

interface RequestHandle {
  controller: AbortController;
  timedOut: boolean;
  timer: number;
}

type ClaimButtonState = 'loading' | 'key' | 'success' | 'failed' | 'error';

function redirectFor(session: SessionInfo): void {
  window.location.assign(resolveNextPath(nextParam, session.role));
}

function showError(message: string, invalid = false): void {
  errorNode.textContent = message;
  if (invalid) keyInput.setAttribute('aria-invalid', 'true');
  else keyInput.removeAttribute('aria-invalid');
}

function stripInvitationHash(): void {
  if (window.location.hash.toLowerCase().includes('invitacion')) {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  }
}

function setClaimButtons(state: ClaimButtonState): void {
  const keyVisible = state === 'key' || state === 'success' || state === 'failed';
  claimCopyButton.hidden = !keyVisible;
  claimRevealButton.hidden = !keyVisible;
  claimContinueButton.hidden = state !== 'success';
  claimRetryButton.hidden = state !== 'failed';
  claimCloseButton.hidden = state === 'success';
}

function clearClaimTimer(): void {
  if (claimTimer !== undefined) {
    window.clearTimeout(claimTimer);
    claimTimer = undefined;
  }
}

function beginRequest(): RequestHandle {
  clearClaimTimer();
  if (claimAbort) {
    const previous = claimAbort;
    claimAbort = null;
    previous.abort();
  }
  const controller = new AbortController();
  claimAbort = controller;
  const handle: RequestHandle = { controller, timedOut: false, timer: 0 };
  handle.timer = window.setTimeout(() => {
    if (claimAbort === controller) {
      handle.timedOut = true;
      controller.abort();
    }
  }, CLAIM_TIMEOUT_MS);
  claimTimer = handle.timer;
  return handle;
}

function endRequest(handle: RequestHandle): void {
  window.clearTimeout(handle.timer);
  if (claimTimer === handle.timer) claimTimer = undefined;
  if (claimAbort === handle.controller) claimAbort = null;
}

function cancelClaim(): void {
  claimSequence += 1;
  sessionAttempt += 1;
  clearClaimTimer();
  if (claimAbort) {
    const controller = claimAbort;
    claimAbort = null;
    controller.abort();
  }
}

function showClaimLoading(): void {
  claimDialog.setAttribute('aria-busy', 'true');
  claimTitle.textContent = 'Canjear invitación';
  claimMessage.textContent = 'Canjeando invitación…';
  claimData.hidden = true;
  claimLabel.textContent = '';
  claimExpires.textContent = '';
  claimKeyMasked.textContent = '';
  claimNote.textContent = '';
  claimReveal.clear();
  setClaimButtons('loading');
  openDialog(claimDialog);
  claimDialog.focus();
}

function fillClaimKeyInfo(exchange: Record<string, unknown>, session?: SessionInfo): void {
  const keyId = typeof exchange.key_id === 'string' ? exchange.key_id : session?.key_id ?? '';
  const label =
    typeof exchange.label === 'string' && exchange.label !== ''
      ? exchange.label
      : session?.label ?? 'Sin etiqueta';
  const expires = exchange.expires_at ?? session?.expires_at;
  claimLabel.textContent = label;
  claimExpires.textContent = formatDateTime(expires);
  claimKeyMasked.textContent = keyId ? `aabq_prod_${keyId.slice(0, 4)}…` : 'Clave activa';
  claimData.hidden = false;
}

function showClaimKeyReady(exchange: Record<string, unknown>): void {
  claimDialog.removeAttribute('aria-busy');
  claimTitle.textContent = 'Invitación canjeada';
  claimMessage.textContent = 'La clave ya está lista. Iniciando sesión…';
  fillClaimKeyInfo(exchange);
  claimNote.textContent = '';
  setClaimButtons('key');
}

function showClaimSuccess(exchange: Record<string, unknown>, session: SessionInfo): void {
  claimDialog.removeAttribute('aria-busy');
  claimTitle.textContent = 'Invitación canjeada';
  claimMessage.textContent = 'Sesión iniciada. La clave queda en esta ventana; guárdala: no se vuelve a mostrar.';
  fillClaimKeyInfo(exchange, session);
  setClaimButtons('success');
  claimContinueButton.focus();
}

function showClaimSessionFailed(): void {
  claimDialog.removeAttribute('aria-busy');
  claimTitle.textContent = 'Clave creada';
  claimMessage.textContent =
    'La clave se creó, pero no se pudo iniciar la sesión. Guárdala e inténtalo de nuevo.';
  setClaimButtons('failed');
  claimRetryButton.focus();
}

function showClaimError(message: string): void {
  claimDialog.removeAttribute('aria-busy');
  pendingKey = null;
  pendingExchange = null;
  pendingSession = null;
  claimReveal.clear();
  claimData.hidden = true;
  claimNote.textContent = '';
  claimTitle.textContent = 'No se pudo canjear la invitación';
  claimMessage.textContent = message;
  setClaimButtons('error');
  claimCloseButton.focus();
}

function handleClaimClosed(): void {
  const outcome = pendingSession;
  cancelClaim();
  activeClaimToken = null;
  claimDialog.removeAttribute('aria-busy');
  pendingKey = null;
  pendingExchange = null;
  pendingSession = null;
  claimReveal.clear();
  claimData.hidden = true;
  claimNote.textContent = '';
  setClaimButtons('error');
  stripInvitationHash();
  const resolve = claimResolve;
  claimResolve = null;
  if (resolve) resolve(outcome);
}

async function attemptSession(sequence: number): Promise<void> {
  const apiKey = pendingKey;
  const exchange = pendingExchange;
  if (!apiKey || !exchange) return;
  const attempt = ++sessionAttempt;
  const handle = beginRequest();
  claimDialog.setAttribute('aria-busy', 'true');
  claimMessage.textContent = attempt > 1 ? 'Reintentando sesión…' : 'La clave ya está lista. Iniciando sesión…';
  setClaimButtons('key');
  try {
    const session = await apiFetch<SessionInfo>('/api/v1/session', {
      method: 'POST',
      body: { api_key: apiKey },
      redirectOn401: false,
      signal: handle.controller.signal,
    });
    endRequest(handle);
    if (sequence !== claimSequence || attempt !== sessionAttempt || !claimDialog.open) return;
    pendingSession = session;
    showClaimSuccess(exchange, session);
  } catch {
    endRequest(handle);
    if (sequence !== claimSequence || attempt !== sessionAttempt || !claimDialog.open) return;
    pendingSession = null;
    showClaimSessionFailed();
  }
}

async function runExchange(token: string, sequence: number): Promise<void> {
  const handle = beginRequest();
  try {
    const exchange = await apiFetch<Record<string, unknown>>('/api/v1/invitations/exchange', {
      method: 'POST',
      body: { token },
      redirectOn401: false,
      signal: handle.controller.signal,
    });
    endRequest(handle);
    if (sequence !== claimSequence || !claimDialog.open) return;
    const apiKey = typeof exchange.api_key === 'string' ? exchange.api_key : '';
    if (apiKey === '') {
      showClaimError('No se pudo obtener la clave. Inténtalo de nuevo o solicítala por correo.');
      return;
    }
    pendingKey = apiKey;
    pendingExchange = exchange;
    claimReveal.setKey(apiKey);
    stripInvitationHash();
    showClaimKeyReady(exchange);
    await attemptSession(sequence);
  } catch (error) {
    endRequest(handle);
    if (sequence !== claimSequence || !claimDialog.open) return;
    const message = handle.timedOut
      ? 'La solicitud tardó demasiado. Revisa tu conexión e inténtalo de nuevo.'
      : error instanceof PanelApiError
        ? error.message
        : 'No se pudo canjear la invitación. Inténtalo de nuevo.';
    showClaimError(message);
  }
}

function claimInvitation(token: string): Promise<SessionInfo | null> {
  return new Promise((resolve) => {
    activeClaimToken = token;
    claimResolve = resolve;
    pendingKey = null;
    pendingExchange = null;
    pendingSession = null;
    cancelClaim();
    const sequence = claimSequence;
    showClaimLoading();
    void runExchange(token, sequence);
  });
}

async function startClaimFlow(token: string): Promise<void> {
  const session = await claimInvitation(token);
  if (session) redirectFor(session);
}

function processHashClaim(): void {
  const hash = window.location.hash;
  const token = parseInvitationHash(hash);
  if (!token) {
    if (hash.toLowerCase().includes('invitacion')) stripInvitationHash();
    return;
  }
  if (claimResolve !== null || claimDialog.open || activeClaimToken === token) return;
  void startClaimFlow(token);
}

function onHashChange(): void {
  processHashClaim();
}

claimContinueButton.addEventListener('click', () => {
  if (pendingSession) closeDialog(claimDialog);
});
claimRetryButton.addEventListener('click', () => {
  if (!pendingKey || !claimDialog.open) return;
  void attemptSession(claimSequence);
});
claimCloseButton.addEventListener('click', () => {
  closeDialog(claimDialog);
});
claimDialog.addEventListener('close', handleClaimClosed);

function submitInviteCode(): void {
  inviteError.textContent = '';
  const token = normalizeInvitationCode(inviteInput.value);
  if (token === null) {
    inviteError.textContent = 'Código de invitación inválido.';
    inviteInput.focus();
    return;
  }
  inviteInput.value = '';
  void startClaimFlow(token);
}

inviteSubmit.addEventListener('click', submitInviteCode);
inviteInput.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  submitInviteCode();
});

form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (submitting) return;
  const apiKey = keyInput.value.trim();
  if (apiKey === '') {
    showError('Escribe tu clave de API.', true);
    keyInput.focus();
    return;
  }
  showError('');
  submitting = true;
  submitButton.disabled = true;
  submitButton.textContent = 'Entrando…';
  void apiFetch<SessionInfo>('/api/v1/session', {
    method: 'POST',
    body: { api_key: apiKey },
    redirectOn401: false,
  }).then(
    (session) => {
      redirectFor(session);
    },
    (error: unknown) => {
      const message =
        error instanceof PanelApiError ? error.message : 'No se pudo iniciar sesión. Inténtalo de nuevo.';
      showError(message, error instanceof PanelApiError && (error.status === 401 || error.status === 403 || error.status === 422));
      submitting = false;
      submitButton.disabled = false;
      submitButton.textContent = 'Entrar';
      keyInput.focus();
    },
  );
});

async function boot(): Promise<void> {
  initTheme();
  window.addEventListener('hashchange', onHashChange);
  const hash = window.location.hash;
  const token = parseInvitationHash(hash);
  if (token) {
    const claimed = await claimInvitation(token);
    if (claimed) {
      redirectFor(claimed);
      return;
    }
  } else if (hash.toLowerCase().includes('invitacion')) {
    stripInvitationHash();
  }
  try {
    const session = await getSession();
    if (session) {
      redirectFor(session);
      return;
    }
  } catch (error) {
    if (error instanceof PanelApiError) showError(error.message);
  }
  keyInput.focus();
}

void boot();

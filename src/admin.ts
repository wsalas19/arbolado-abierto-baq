import '@fontsource-variable/fraunces';
import '@fontsource-variable/inter';
import './landing.css';
import './panel.css';
import { createKeyReveal } from './key-reveal';
import { initModerationPanel, type ModerationController } from './moderation-panel';
import {
  PanelApiError,
  apiFetch,
  byId,
  clear,
  closeDialog,
  downloadNdjson,
  exportStatusLabel,
  formatDateTime,
  formatNumber,
  getSession,
  h,
  invitationStatusLabel,
  logout,
  openDialog,
  permissionsLabel,
  redirectToLogin,
  roleFromScopes,
  roleLabel,
  setStatus,
  type SessionInfo,
} from './panel-common';
import { initTheme } from './theme';

type TabName = 'overview' | 'moderation' | 'keys' | 'invitations' | 'exports' | 'maintenance';

const TABS: TabName[] = ['overview', 'moderation', 'keys', 'invitations', 'exports', 'maintenance'];
const DAY_MS = 24 * 60 * 60 * 1000;
const CHECKSUM_RE = /^sha256:[0-9a-f]{64}$/;
const ALL_SCOPES = [
  'trees:write',
  'moderation:read',
  'moderation:write',
  'submissions:contact',
  'export:read',
  'export:write',
  'keys:admin',
];

interface KeyInfo {
  key_id: string;
  label: string;
  scopes: string[];
  tier: string;
  created_by?: string | null;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
}

interface InvitationInfo {
  id: string;
  label: string;
  role: string;
  key_valid_days: number;
  created_by: string;
  created_at: string;
  expires_at: string;
  used_at: string | null;
  revoked_at: string | null;
  key_id: string | null;
  key_expires_at: string | null;
  status: string;
}

interface ExportInfo {
  id: string;
  status: string;
  created_at: string;
  completed_at: string | null;
  tree_count: number;
  checksum: string;
  snapshot_version: string | null;
}

interface Overview {
  submissions: { pending: number; approved: number; rejected: number; duplicate: number; withdrawn: number; total: number };
  additions: { unexported: number; total: number };
  keys: { active: number; revoked: number; total: number };
  invitations: { pending: number; used: number; revoked: number; expired: number; total: number };
  exports: { open: number; completed: number; abandoned: number; total: number };
  daily: { date: string; submissions_used: number; limit: number };
}

const sessionBox = byId<HTMLDivElement>('session-box');
const sessionLabel = byId<HTMLSpanElement>('session-label');
const sessionRole = byId<HTMLSpanElement>('session-role');
const logoutButton = byId<HTMLButtonElement>('logout-button');
const tabButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.tab'));
const moderationRoot = byId<HTMLElement>('moderation-root');

const overviewRoot = byId<HTMLDivElement>('overview-root');
const overviewStatus = byId<HTMLParagraphElement>('overview-status');
const overviewRefresh = byId<HTMLButtonElement>('overview-refresh');

const keyForm = byId<HTMLFormElement>('key-form');
const keyLabelInput = byId<HTMLInputElement>('key-label');
const keyRoleSelect = byId<HTMLSelectElement>('key-role');
const keyExpiryInput = byId<HTMLInputElement>('key-expiry-days');
const keyNoExpiry = byId<HTMLInputElement>('key-no-expiry');
const keyFormError = byId<HTMLParagraphElement>('key-form-error');
const keySubmit = byId<HTMLButtonElement>('key-submit');
const keysBody = byId<HTMLTableSectionElement>('keys-body');
const keysTableWrap = keysBody.closest<HTMLDivElement>('.table-wrap');
const keysStatus = byId<HTMLParagraphElement>('keys-status');
const keyDialog = byId<HTMLDialogElement>('key-dialog');
const keyDialogMessage = byId<HTMLParagraphElement>('key-dialog-message');
const keyDialogId = byId<HTMLElement>('key-dialog-id');
const keyDialogLabel = byId<HTMLElement>('key-dialog-label');
const keyDialogRole = byId<HTMLElement>('key-dialog-role');
const keyDialogExpires = byId<HTMLElement>('key-dialog-expires');
const keyDialogClose = byId<HTMLButtonElement>('key-dialog-close');

const invitationForm = byId<HTMLFormElement>('invitation-form');
const invitationLabelInput = byId<HTMLInputElement>('invitation-label');
const invitationRoleSelect = byId<HTMLSelectElement>('invitation-role');
const invitationExpiresInput = byId<HTMLInputElement>('invitation-expires-days');
const invitationKeyDaysInput = byId<HTMLInputElement>('invitation-key-days');
const invitationFormError = byId<HTMLParagraphElement>('invitation-form-error');
const invitationSubmit = byId<HTMLButtonElement>('invitation-submit');
const invitationsBody = byId<HTMLTableSectionElement>('invitations-body');
const invitationsStatus = byId<HTMLParagraphElement>('invitations-status');
const inviteDialog = byId<HTMLDialogElement>('invite-dialog');
const inviteDialogMessage = byId<HTMLParagraphElement>('invite-dialog-message');
const inviteDialogUrl = byId<HTMLInputElement>('invite-dialog-url');
const inviteDialogNote = byId<HTMLParagraphElement>('invite-dialog-note');
const inviteDialogCopy = byId<HTMLButtonElement>('invite-dialog-copy');
const inviteDialogClose = byId<HTMLButtonElement>('invite-dialog-close');

const exportForm = byId<HTMLFormElement>('export-form');
const exportLimitInput = byId<HTMLInputElement>('export-limit');
const exportFormError = byId<HTMLParagraphElement>('export-form-error');
const exportSubmit = byId<HTMLButtonElement>('export-submit');
const exportsStatus = byId<HTMLParagraphElement>('exports-status');
const exportsList = byId<HTMLDivElement>('exports-list');
const exportsRefresh = byId<HTMLButtonElement>('exports-refresh');

const compactForm = byId<HTMLFormElement>('compact-form');
const compactGraceInput = byId<HTMLInputElement>('compact-grace-days');
const compactDryRun = byId<HTMLInputElement>('compact-dry-run');
const compactFormError = byId<HTMLParagraphElement>('compact-form-error');
const compactSubmit = byId<HTMLButtonElement>('compact-submit');
const compactStatus = byId<HTMLParagraphElement>('compact-status');
const compactResult = byId<HTMLUListElement>('compact-result');

const keyReveal = createKeyReveal({
  revealedInput: byId<HTMLInputElement>('key-dialog-revealed'),
  revealButton: byId<HTMLButtonElement>('key-dialog-reveal'),
  copyButton: byId<HTMLButtonElement>('key-dialog-copy'),
  note: byId<HTMLParagraphElement>('key-dialog-note'),
});

let session: SessionInfo | null = null;
let moderation: ModerationController | null = null;
let activeTab: TabName = 'overview';

function parseIntegerInput(raw: string, min: number, max: number): number | null {
  const text = raw.trim();
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  return Number.isInteger(value) && value >= min && value <= max ? value : null;
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof PanelApiError ? error.message : fallback;
}

function statCell(value: string, label: string): HTMLElement {
  return h('div', { className: 'stat-cell' }, [
    h('span', { className: 'stat-cell__value', text: value }),
    h('span', { className: 'stat-cell__label', text: label }),
  ]);
}

function statSection(title: string, cells: HTMLElement[]): HTMLElement {
  return h('section', { className: 'detail-section' }, [
    h('h3', { text: title }),
    h('div', { className: 'stats-grid' }, cells),
  ]);
}

async function loadOverview(): Promise<void> {
  overviewRefresh.disabled = true;
  setStatus(overviewStatus, 'Cargando resumen…');
  try {
    const data = await apiFetch<Overview>('/api/v1/admin/overview');
    clear(overviewRoot);
    overviewRoot.append(
      statSection('Aportes', [
        statCell(formatNumber(data.submissions.pending), 'Pendientes'),
        statCell(formatNumber(data.submissions.approved), 'Aprobados'),
        statCell(formatNumber(data.submissions.rejected), 'Rechazados'),
        statCell(formatNumber(data.submissions.duplicate), 'Duplicados'),
        statCell(formatNumber(data.submissions.withdrawn), 'Retirados'),
        statCell(formatNumber(data.submissions.total), 'Total'),
      ]),
      statSection('Censo', [
        statCell(formatNumber(data.additions.unexported), 'Aportes sin exportar'),
        statCell(formatNumber(data.additions.total), 'Aportes totales'),
      ]),
      statSection('Claves', [
        statCell(formatNumber(data.keys.active), 'Activas'),
        statCell(formatNumber(data.keys.revoked), 'Revocadas'),
        statCell(formatNumber(data.keys.total), 'Total'),
      ]),
      statSection('Invitaciones', [
        statCell(formatNumber(data.invitations.pending), 'Pendientes'),
        statCell(formatNumber(data.invitations.used), 'Usadas'),
        statCell(formatNumber(data.invitations.revoked), 'Revocadas'),
        statCell(formatNumber(data.invitations.expired), 'Expiradas'),
        statCell(formatNumber(data.invitations.total), 'Total'),
      ]),
      statSection('Exportaciones', [
        statCell(formatNumber(data.exports.open), 'Abiertas'),
        statCell(formatNumber(data.exports.completed), 'Completadas'),
        statCell(formatNumber(data.exports.abandoned), 'Abandonadas'),
        statCell(formatNumber(data.exports.total), 'Total'),
      ]),
      statSection('Cupo diario', [
        statCell(
          `${formatNumber(data.daily.submissions_used)} / ${formatNumber(data.daily.limit)}`,
          `Aportes usados (${data.daily.date})`,
        ),
      ]),
    );
    setStatus(overviewStatus, '');
  } catch (error) {
    setStatus(overviewStatus, errorMessage(error, 'No se pudo cargar el resumen.'), 'error');
  } finally {
    overviewRefresh.disabled = false;
  }
}

async function loadKeys(preserveStatus = false): Promise<void> {
  if (!preserveStatus) setStatus(keysStatus, 'Cargando claves…');
  try {
    const data = await apiFetch<{ keys: KeyInfo[] }>('/api/v1/admin/keys?include_revoked=true');
    clear(keysBody);
    if (data.keys.length === 0) {
      keysBody.append(
        h('tr', {}, [h('td', { text: 'No hay claves registradas.', attrs: { colspan: '8' } })]),
      );
      if (!preserveStatus) setStatus(keysStatus, '');
      return;
    }
    for (const item of data.keys) {
      const role = roleFromScopes(item.scopes);
      const expired = item.expires_at !== null && Date.parse(item.expires_at) <= Date.now();
      const revoked = item.revoked_at !== null;
      const status = revoked ? 'Revocada' : expired ? 'Expirada' : 'Activa';
      const badgeStatus = revoked ? 'revoked' : expired ? 'expired' : 'active';
      const actionCell = h('td');
      if (!revoked && !expired) {
        const revokeButton = h('button', {
          className: 'btn btn--ghost',
          text: 'Revocar',
          attrs: { type: 'button' },
        });
        revokeButton.addEventListener('click', () => {
          revokeButton.disabled = true;
          setStatus(keysStatus, 'Revocando clave…');
          void apiFetch<Record<string, unknown>>(
            `/api/v1/admin/keys/${encodeURIComponent(item.key_id)}/revoke`,
            { method: 'POST' },
          ).then(
            () => {
              setStatus(keysStatus, 'Clave revocada.', 'ok');
              void loadKeys(true);
            },
            (error: unknown) => {
              setStatus(keysStatus, errorMessage(error, 'No se pudo revocar la clave.'), 'error');
              revokeButton.disabled = false;
            },
          );
        });
        actionCell.append(revokeButton);
      }
      keysBody.append(
        h('tr', {}, [
          h('td', {}, [
            h('div', { className: 'cell-stack' }, [
              h('span', { text: item.label }),
              h('small', { className: 'mono', text: item.key_id }),
            ]),
          ]),
          h('td', { text: roleLabel(role) }),
          h('td', { className: 'cell-permissions', text: permissionsLabel(item.scopes ?? []) }),
          h('td', { text: formatDateTime(item.created_at) }),
          h('td', { text: item.expires_at ? formatDateTime(item.expires_at) : 'Sin vencimiento' }),
          h('td', {}, [h('span', { className: `badge badge--${badgeStatus}`, text: status })]),
          actionCell,
        ]),
      );
    }
    if (keysTableWrap) keysTableWrap.scrollLeft = 0;
    if (!preserveStatus) setStatus(keysStatus, '');
  } catch (error) {
    setStatus(keysStatus, errorMessage(error, 'No se pudieron cargar las claves.'), 'error');
  }
}

function keyPreset(role: string): { tier: string; scopes: string[] } {
  if (role === 'reviewer') return { tier: 'trusted', scopes: ['moderation:read', 'moderation:write'] };
  if (role === 'admin') return { tier: 'trusted', scopes: [...ALL_SCOPES] };
  return { tier: 'collaborator', scopes: ['trees:write'] };
}

keyForm.addEventListener('submit', (event) => {
  event.preventDefault();
  keyFormError.textContent = '';
  const label = keyLabelInput.value.trim();
  if (label === '') {
    keyFormError.textContent = 'Escribe una etiqueta.';
    keyLabelInput.focus();
    return;
  }
  if (Array.from(label).length > 80) {
    keyFormError.textContent = 'La etiqueta no puede superar 80 caracteres.';
    keyLabelInput.focus();
    return;
  }
  let expiresAt: string | null = null;
  if (!keyNoExpiry.checked) {
    const days = parseIntegerInput(keyExpiryInput.value, 1, 3650);
    if (days === null) {
      keyFormError.textContent = 'Los días de vigencia deben ser un entero entre 1 y 3650.';
      keyExpiryInput.focus();
      return;
    }
    expiresAt = new Date(Date.now() + days * DAY_MS).toISOString();
  }
  const role = keyRoleSelect.value;
  const preset = keyPreset(role);
  keySubmit.disabled = true;
  void apiFetch<{ api_key: string; key: KeyInfo }>('/api/v1/admin/keys', {
    method: 'POST',
    body: { label, scopes: preset.scopes, tier: preset.tier, expires_at: expiresAt },
  }).then(
    (data) => {
      keyReveal.setKey(data.api_key);
      keyDialogMessage.textContent = 'Guárdala: no se vuelve a mostrar.';
      keyDialogId.textContent = data.key.key_id;
      keyDialogLabel.textContent = data.key.label;
      keyDialogRole.textContent = roleLabel(roleFromScopes(data.key.scopes));
      keyDialogExpires.textContent = data.key.expires_at
        ? formatDateTime(data.key.expires_at)
        : 'Sin vencimiento';
      openDialog(keyDialog);
      byId<HTMLButtonElement>('key-dialog-reveal').focus();
      keyForm.reset();
      keyExpiryInput.value = '90';
      void loadKeys();
    },
    (error: unknown) => {
      keyFormError.textContent = errorMessage(error, 'No se pudo crear la clave.');
    },
  ).finally(() => {
    keySubmit.disabled = false;
  });
});

keyDialogClose.addEventListener('click', () => {
  closeDialog(keyDialog);
});
keyDialog.addEventListener('close', () => {
  keyReveal.clear();
});

async function loadInvitations(preserveStatus = false): Promise<void> {
  if (!preserveStatus) setStatus(invitationsStatus, 'Cargando invitaciones…');
  try {
    const data = await apiFetch<{ items: InvitationInfo[] }>('/api/v1/admin/invitations?limit=100');
    clear(invitationsBody);
    if (data.items.length === 0) {
      invitationsBody.append(
        h('tr', {}, [h('td', { text: 'No hay invitaciones registradas.', attrs: { colspan: '7' } })]),
      );
      if (!preserveStatus) setStatus(invitationsStatus, '');
      return;
    }
    for (const item of data.items) {
      const status = item.status === 'active' ? 'pending' : item.status;
      const actionCell = h('td');
      if (status === 'pending') {
        const revokeButton = h('button', {
          className: 'btn btn--ghost',
          text: 'Revocar',
          attrs: { type: 'button' },
        });
        revokeButton.addEventListener('click', () => {
          revokeButton.disabled = true;
          setStatus(invitationsStatus, 'Revocando invitación…');
          void apiFetch<Record<string, unknown>>(
            `/api/v1/admin/invitations/${encodeURIComponent(item.id)}/revoke`,
            { method: 'POST' },
          ).then(
            () => {
              setStatus(invitationsStatus, 'Invitación revocada.', 'ok');
              void loadInvitations(true);
            },
            (error: unknown) => {
              setStatus(invitationsStatus, errorMessage(error, 'No se pudo revocar la invitación.'), 'error');
              revokeButton.disabled = false;
            },
          );
        });
        actionCell.append(revokeButton);
      }
      invitationsBody.append(
        h('tr', {}, [
          h('td', {}, [
            h('div', { className: 'cell-stack' }, [
              h('span', { text: item.label }),
              h('small', { className: 'mono', text: item.id }),
            ]),
          ]),
          h('td', { text: roleLabel(item.role) }),
          h('td', {}, [h('span', { className: `badge badge--${status}`, text: invitationStatusLabel(item.status) })]),
          h('td', { text: formatDateTime(item.created_at) }),
          h('td', { text: formatDateTime(item.expires_at) }),
          h('td', { text: item.key_id ? item.key_id : 'Sin usar', className: item.key_id ? 'mono' : '' }),
          actionCell,
        ]),
      );
    }
    if (!preserveStatus) setStatus(invitationsStatus, '');
  } catch (error) {
    setStatus(invitationsStatus, errorMessage(error, 'No se pudieron cargar las invitaciones.'), 'error');
  }
}

invitationForm.addEventListener('submit', (event) => {
  event.preventDefault();
  invitationFormError.textContent = '';
  const label = invitationLabelInput.value.trim();
  if (label === '') {
    invitationFormError.textContent = 'Escribe una etiqueta.';
    invitationLabelInput.focus();
    return;
  }
  if (Array.from(label).length > 80) {
    invitationFormError.textContent = 'La etiqueta no puede superar 80 caracteres.';
    invitationLabelInput.focus();
    return;
  }
  const expiresDays = parseIntegerInput(invitationExpiresInput.value, 1, 30);
  if (expiresDays === null) {
    invitationFormError.textContent = 'Los días para canjearla deben ser un entero entre 1 y 30.';
    invitationExpiresInput.focus();
    return;
  }
  const keyDays = parseIntegerInput(invitationKeyDaysInput.value, 1, 365);
  if (keyDays === null) {
    invitationFormError.textContent = 'Los días de vigencia de la clave deben ser un entero entre 1 y 365.';
    invitationKeyDaysInput.focus();
    return;
  }
  const role = invitationRoleSelect.value;
  invitationSubmit.disabled = true;
  void apiFetch<Record<string, unknown>>('/api/v1/admin/invitations', {
    method: 'POST',
    body: { label, role, expires_in_days: expiresDays, key_valid_days: keyDays },
  }).then(
    (data) => {
      const token = typeof data.token === 'string' ? data.token : '';
      const path = role === 'reviewer' ? '/login/' : '/aportar/';
      const url =
        typeof data.url === 'string' && data.url !== ''
          ? data.url
          : token
            ? `${window.location.origin}${path}#invitacion=${token}`
            : '';
      inviteDialogMessage.textContent = `Invitación para ${label} (${roleLabel(role)}). Caduca en ${expiresDays} días y la clave durará ${keyDays} días.`;
      inviteDialogUrl.value = url;
      inviteDialogNote.textContent = '';
      openDialog(inviteDialog);
      inviteDialogCopy.focus();
      invitationForm.reset();
      invitationExpiresInput.value = '7';
      invitationKeyDaysInput.value = '90';
      void loadInvitations();
    },
    (error: unknown) => {
      invitationFormError.textContent = errorMessage(error, 'No se pudo crear la invitación.');
    },
  ).finally(() => {
    invitationSubmit.disabled = false;
  });
});

inviteDialogCopy.addEventListener('click', () => {
  const url = inviteDialogUrl.value;
  if (url === '') return;
  const copy = async (): Promise<void> => {
    if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
      throw new Error('clipboard unavailable');
    }
    await navigator.clipboard.writeText(url);
  };
  copy().then(
    () => {
      inviteDialogNote.textContent = 'Enlace copiado al portapapeles.';
      inviteDialogCopy.textContent = 'Copiado';
    },
    () => {
      inviteDialogUrl.focus();
      inviteDialogUrl.select();
      inviteDialogNote.textContent =
        'No se pudo copiar automáticamente. El enlace está seleccionado: cópialo con Ctrl+C.';
    },
  );
});
inviteDialogClose.addEventListener('click', () => {
  closeDialog(inviteDialog);
});
inviteDialog.addEventListener('close', () => {
  inviteDialogUrl.value = '';
  inviteDialogNote.textContent = '';
  inviteDialogCopy.textContent = 'Copiar enlace';
});

function renderExports(items: ExportInfo[]): void {
  clear(exportsList);
  if (items.length === 0) {
    exportsList.append(
      h('p', { className: 'panel-empty', text: 'No hay lotes de exportación.' }),
    );
    return;
  }
  for (const batch of items) {
    const meta = h('p', { className: 'batch-meta' }, [
      h('span', { text: `Aportes: ${formatNumber(batch.tree_count)}` }),
      h('span', { text: `Creado: ${formatDateTime(batch.created_at)}` }),
      h('span', { text: `Completado: ${batch.completed_at ? formatDateTime(batch.completed_at) : 'Sin completar'}` }),
      h('span', { text: `Versión: ${batch.snapshot_version ?? 'Sin versión'}` }),
      h('span', { className: 'mono', text: batch.checksum }),
    ]);
    const card = h('article', { className: 'batch-card' }, [
      h('div', { className: 'batch-head' }, [
        h('h3', { className: 'batch-title', text: `Lote ${batch.id}` }),
        h('span', { className: `badge badge--${batch.status}`, text: exportStatusLabel(batch.status) }),
      ]),
      meta,
    ]);
    if (batch.status === 'open') {
      const actions = h('div', { className: 'batch-actions' });
      const downloadButton = h('button', {
        className: 'btn btn--ghost',
        text: 'Descargar NDJSON',
        attrs: { type: 'button' },
      });
      downloadButton.addEventListener('click', () => {
        downloadButton.disabled = true;
        void downloadNdjson(
          `/api/v1/admin/export?batch=${encodeURIComponent(batch.id)}`,
          `export_${batch.id}.ndjson`,
        ).then(
          () => {
            setStatus(exportsStatus, 'NDJSON descargado.', 'ok');
          },
          (error: unknown) => {
            setStatus(exportsStatus, errorMessage(error, 'No se pudo descargar el NDJSON.'), 'error');
          },
        ).finally(() => {
          downloadButton.disabled = false;
        });
      });
      actions.append(downloadButton);

      const checksumInput = h('input', {
        attrs: { type: 'text', value: batch.checksum, spellcheck: 'false', autocomplete: 'off' },
      });
      const versionInput = h('input', {
        attrs: { type: 'text', placeholder: 'AAAA-MM-DD', autocomplete: 'off' },
      });
      const completeButton = h('button', {
        className: 'btn btn--ghost',
        text: 'Completar',
        attrs: { type: 'button' },
      });
      const completeError = h('p', { className: 'field-error', attrs: { role: 'alert' } });
      completeButton.addEventListener('click', () => {
        completeError.textContent = '';
        const checksum = checksumInput.value.trim();
        const version = versionInput.value.trim();
        if (!CHECKSUM_RE.test(checksum)) {
          completeError.textContent = 'El checksum debe tener el formato sha256:<64 hex>.';
          checksumInput.focus();
          return;
        }
        if (version === '' || version.length > 64) {
          completeError.textContent = 'Escribe la versión del snapshot (máximo 64 caracteres).';
          versionInput.focus();
          return;
        }
        completeButton.disabled = true;
        setStatus(exportsStatus, 'Completando lote…');
        void apiFetch<Record<string, unknown>>(
          `/api/v1/admin/exports/${encodeURIComponent(batch.id)}/complete`,
          { method: 'POST', body: { checksum, snapshot_version: version } },
        ).then(
          () => {
            setStatus(exportsStatus, 'Lote completado.', 'ok');
            void loadExports(true);
          },
          (error: unknown) => {
            setStatus(exportsStatus, errorMessage(error, 'No se pudo completar el lote.'), 'error');
            completeButton.disabled = false;
          },
        );
      });
      const abandonButton = h('button', {
        className: 'btn btn--ghost',
        text: 'Abandonar',
        attrs: { type: 'button' },
      });
      abandonButton.addEventListener('click', () => {
        abandonButton.disabled = true;
        setStatus(exportsStatus, 'Abandonando lote…');
        void apiFetch<Record<string, unknown>>(
          `/api/v1/admin/exports/${encodeURIComponent(batch.id)}/abandon`,
          { method: 'POST' },
        ).then(
          () => {
            setStatus(exportsStatus, 'Lote abandonado.', 'ok');
            void loadExports(true);
          },
          (error: unknown) => {
            setStatus(exportsStatus, errorMessage(error, 'No se pudo abandonar el lote.'), 'error');
            abandonButton.disabled = false;
          },
        );
      });

      card.append(
        actions,
        h('div', { className: 'batch-actions' }, [
          h('div', { className: 'field' }, [
            h('label', { text: 'Checksum del NDJSON' }),
            checksumInput,
          ]),
          h('div', { className: 'field' }, [
            h('label', { text: 'Versión del snapshot' }),
            versionInput,
          ]),
          completeButton,
          abandonButton,
        ]),
        completeError,
      );
    }
    exportsList.append(card);
  }
}

async function loadExports(preserveStatus = false): Promise<void> {
  if (!preserveStatus) setStatus(exportsStatus, 'Cargando lotes…');
  try {
    const data = await apiFetch<{ items: ExportInfo[] }>('/api/v1/admin/exports?limit=100');
    renderExports(data.items);
    if (!preserveStatus) setStatus(exportsStatus, '');
  } catch (error) {
    setStatus(exportsStatus, errorMessage(error, 'No se pudieron cargar los lotes.'), 'error');
  }
}

exportForm.addEventListener('submit', (event) => {
  event.preventDefault();
  exportFormError.textContent = '';
  const limit = parseIntegerInput(exportLimitInput.value, 1, 1000);
  if (limit === null) {
    exportFormError.textContent = 'El límite debe ser un entero entre 1 y 1000.';
    exportLimitInput.focus();
    return;
  }
  exportSubmit.disabled = true;
  void apiFetch<ExportInfo>('/api/v1/admin/exports', { method: 'POST', body: { limit } }).then(
    () => {
      setStatus(exportsStatus, 'Lote abierto.', 'ok');
      void loadExports(true);
    },
    (error: unknown) => {
      setStatus(exportsStatus, errorMessage(error, 'No se pudo abrir el lote.'), 'error');
    },
  ).finally(() => {
    exportSubmit.disabled = false;
  });
});
exportsRefresh.addEventListener('click', () => {
  void loadExports();
});

compactForm.addEventListener('submit', (event) => {
  event.preventDefault();
  compactFormError.textContent = '';
  const graceDays = parseIntegerInput(compactGraceInput.value, 1, 365);
  if (graceDays === null) {
    compactFormError.textContent = 'Los días de gracia deben ser un entero entre 1 y 365.';
    compactGraceInput.focus();
    return;
  }
  const dryRun = compactDryRun.checked;
  compactSubmit.disabled = true;
  setStatus(compactStatus, 'Compactando…');
  void apiFetch<Record<string, number | boolean>>('/api/v1/admin/maintenance/compact', {
    method: 'POST',
    body: { grace_days: graceDays, dry_run: dryRun },
  }).then(
    (result) => {
      clear(compactResult);
      const rows: Array<[string, unknown]> = [
        ['Simulación', result.dry_run ? 'Sí' : 'No'],
        ['Idempotencia eliminada', formatNumber(result.idempotency_deleted)],
        ['Buckets antiguos eliminados', formatNumber(result.token_buckets_deleted)],
        ['Contadores diarios eliminados', formatNumber(result.daily_counters_deleted)],
        ['Sesiones vencidas eliminadas', formatNumber(result.sessions_deleted)],
        ['Payloads compactados', formatNumber(result.exported_submissions_compacted)],
        ['Contactos aprobados eliminados', formatNumber(result.approved_contacts_deleted)],
      ];
      for (const [label, value] of rows) {
        compactResult.append(
          h('li', {}, [h('strong', { text: `${label}: ` }), String(value)]),
        );
      }
      setStatus(
        compactStatus,
        dryRun ? 'Simulación completada.' : 'Compactación completada.',
        'ok',
      );
    },
    (error: unknown) => {
      setStatus(compactStatus, errorMessage(error, 'No se pudo compactar.'), 'error');
    },
  ).finally(() => {
    compactSubmit.disabled = false;
  });
});

function activateTab(tab: TabName, updateHash = true): void {
  activeTab = tab;
  for (const button of tabButtons) {
    const selected = button.dataset.tab === tab;
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
  }
  for (const name of TABS) {
    const panel = byId<HTMLElement>(`panel-${name}`);
    panel.hidden = name !== tab;
  }
  if (updateHash) {
    window.history.replaceState(
      null,
      '',
      `${window.location.pathname}${window.location.search}#${tab}`,
    );
  }
  if (tab === 'overview') void loadOverview();
  else if (tab === 'moderation') {
    if (!moderation && session) {
      moderation = initModerationPanel({ root: moderationRoot, session, syncHash: false });
    } else if (moderation) {
      void moderation.refresh();
    }
  } else if (tab === 'keys') void loadKeys();
  else if (tab === 'invitations') void loadInvitations();
  else if (tab === 'exports') void loadExports();
}

function tabFromHash(): TabName {
  const raw = window.location.hash.replace(/^#/, '');
  return (TABS as string[]).includes(raw) ? (raw as TabName) : 'overview';
}

for (const button of tabButtons) {
  button.addEventListener('click', () => {
    const tab = button.dataset.tab as TabName | undefined;
    if (tab && TABS.includes(tab)) activateTab(tab);
  });
  button.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const index = TABS.indexOf(activeTab);
    const nextIndex =
      event.key === 'ArrowRight'
        ? (index + 1) % TABS.length
        : (index - 1 + TABS.length) % TABS.length;
    const next = TABS[nextIndex];
    activateTab(next);
    tabButtons.find((item) => item.dataset.tab === next)?.focus();
  });
}

overviewRefresh.addEventListener('click', () => {
  void loadOverview();
});

async function boot(): Promise<void> {
  initTheme();
  logoutButton.addEventListener('click', () => {
    void logout();
  });
  try {
    const current = await getSession();
    if (!current) {
      redirectToLogin();
      return;
    }
    if (current.role !== 'admin') {
      window.location.assign('/review/');
      return;
    }
    session = current;
    sessionLabel.textContent = current.label;
    sessionRole.textContent = roleLabel(current.role);
    sessionBox.hidden = false;
    activateTab(tabFromHash(), false);
  } catch (error) {
    activateTab('overview');
    setStatus(
      overviewStatus,
      errorMessage(error, 'No se pudo comprobar la sesión.'),
      'error',
    );
  }
}

void boot();
void activeTab;

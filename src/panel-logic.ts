export type PanelRole = 'admin' | 'reviewer';

export interface SessionInfo {
  role: PanelRole;
  key_id: string;
  label: string;
  scopes: string[];
  expires_at: string;
}

export interface FieldError {
  field?: string;
  message?: string;
}

export const ROLE_LABELS: Record<string, string> = {
  admin: 'Administrador',
  reviewer: 'Revisor',
  collaborator: 'Colaborador',
};

export const STATUS_LABELS: Record<string, string> = {
  pending: 'Pendiente',
  approved: 'Aprobado',
  rejected: 'Rechazado',
  duplicate: 'Duplicado',
  withdrawn: 'Retirado',
};

export const INVITATION_STATUS_LABELS: Record<string, string> = {
  active: 'Pendiente',
  pending: 'Pendiente',
  used: 'Usada',
  revoked: 'Revocada',
  expired: 'Expirada',
};

export const EXPORT_STATUS_LABELS: Record<string, string> = {
  open: 'Abierto',
  completed: 'Completado',
  abandoned: 'Abandonado',
};

export const REASON_LABELS: Record<string, string> = {
  incomplete: 'Información incompleta',
  duplicate: 'Duplicado',
  off_topic: 'Fuera de alcance',
  invalid: 'No válido',
  other: 'Otro',
};

export const EVENT_LABELS: Record<string, string> = {
  created: 'Creado',
  validated: 'Validado',
  approved: 'Aprobado',
  rejected: 'Rechazado',
  duplicate: 'Marcado como duplicado',
  withdrawn: 'Retirado',
  exported: 'Exportado',
  contact_viewed: 'Contacto consultado',
  compacted: 'Compactado',
};

export const FORM_LABELS: Record<string, string> = {
  Tree: 'Árbol',
  Palm: 'Palmera',
  Shrub: 'Arbusto',
  Grass: 'Hierba o gramínea',
};

export const ORIGIN_LABELS: Record<string, string> = {
  Native: 'Nativa',
  Exotic: 'Exótica',
  Unknown: 'Sin dato',
};

export const ESTADO_LABELS: Record<string, string> = {
  Sano: 'Sano',
  'Parcialmente seco': 'Parcialmente seco',
  'Seco o muerto': 'Seco o muerto',
  'Sin dato': 'Sin dato',
};

export const RIESGO_LABELS: Record<string, string> = {
  ninguno: 'Ninguno',
  moderado: 'Moderado',
  severo: 'Severo',
  sin_dato: 'Sin dato',
};

export const OBSERVATION_LABELS: Record<string, string> = {
  campo: 'Campo',
  foto: 'Foto',
  vecino: 'Vecino',
  otro: 'Otro',
};

export function roleLabel(role: string): string {
  return ROLE_LABELS[role] ?? role;
}

export function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status;
}

export function invitationStatusLabel(status: string): string {
  return INVITATION_STATUS_LABELS[status] ?? status;
}

export function exportStatusLabel(status: string): string {
  return EXPORT_STATUS_LABELS[status] ?? status;
}

export function reasonLabel(reason: string): string {
  return REASON_LABELS[reason] ?? reason;
}

export function eventLabel(event: string): string {
  return EVENT_LABELS[event] ?? event;
}

export function actorLabel(actor: string): string {
  if (actor === 'public') return 'Público';
  if (actor === 'system') return 'Sistema';
  if (actor === 'bootstrap') return 'Bootstrap';
  return `Clave ${actor.length > 8 ? `${actor.slice(0, 8)}…` : actor}`;
}

export function roleFromScopes(scopes: readonly string[]): 'admin' | 'reviewer' | 'collaborator' {
  if (scopes.includes('keys:admin')) return 'admin';
  if (scopes.includes('moderation:read') || scopes.includes('moderation:write')) return 'reviewer';
  return 'collaborator';
}

export function permissionsLabel(scopes: readonly string[]): string {
  const labels: string[] = [];
  if (scopes.includes('trees:write')) labels.push('Aportes');
  if (scopes.includes('moderation:read') || scopes.includes('moderation:write')) labels.push('Moderación');
  if (scopes.includes('submissions:contact')) labels.push('Contacto');
  if (scopes.includes('export:read') || scopes.includes('export:write')) labels.push('Exportar');
  if (scopes.includes('keys:admin')) labels.push('Claves');
  return labels.length > 0 ? labels.join(', ') : 'Sin permisos';
}

export function formatWait(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return 'unos minutos';
  const rounded = Math.ceil(seconds);
  if (rounded < 60) return `${rounded} s`;
  const minutes = Math.floor(rounded / 60);
  const remaining = rounded % 60;
  return remaining > 0 ? `${minutes} min ${remaining} s` : `${minutes} min`;
}

export function problemMessage(
  status: number,
  code: string,
  detail: string,
  retryAfter: number | null,
  errors: readonly FieldError[] = [],
): string {
  const fieldMessage = errors.map((item) => (typeof item.message === 'string' ? item.message : '')).find(Boolean);
  if (status === 0) return 'No se pudo conectar con el servidor. Revisa tu conexión e inténtalo de nuevo.';
  if (status === 400) return detail || 'La solicitud no es válida.';
  if (status === 401) {
    if (code === 'invalid_session') return 'Tu sesión expiró o no es válida. Vuelve a entrar.';
    return 'La clave de API no es válida, expiró o fue revocada.';
  }
  if (status === 403) {
    if (code === 'csrf_failed') return 'No se pudo verificar la solicitud. Recarga la página e inténtalo de nuevo.';
    if (detail && detail.includes('paneles')) return detail;
    return 'Tu cuenta no tiene permiso para esta acción.';
  }
  if (status === 404) return detail || 'No se encontró el recurso solicitado.';
  if (status === 409) {
    if (code === 'invalid_transition') return 'El estado cambió; actualiza e inténtalo de nuevo.';
    if (code === 'no_additions') return 'No hay aportes aprobados sin exportar.';
    if (code === 'export_open') return 'Ya hay un lote de exportación abierto; complétalo o abandónalo.';
    if (code === 'checksum_mismatch') return 'El checksum no coincide con el lote.';
    if (code === 'idempotency_conflict') return 'Ya se recibió una solicitud igual; recarga e inténtalo de nuevo.';
    return detail || 'Hay un conflicto con el estado actual.';
  }
  if (status === 413) return 'La solicitud supera el tamaño máximo permitido.';
  if (status === 415) return 'El formato de la solicitud no es compatible.';
  if (status === 422) return detail || fieldMessage || 'Revisa los datos ingresados.';
  if (status === 429) return `Demasiadas peticiones. Reintenta en ${formatWait(retryAfter)}.`;
  if (status === 503) {
    if (detail) return detail;
    return `El servicio está saturado. Reintenta en ${formatWait(retryAfter)}.`;
  }
  if (status >= 500) return 'Error interno del servidor. Inténtalo más tarde.';
  return detail || 'No se pudo completar la solicitud.';
}

export class PanelApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly detail: string;
  readonly errors: FieldError[];
  readonly retryAfter: number | null;

  constructor(
    status: number,
    code: string,
    message: string,
    options: { detail?: string; errors?: FieldError[]; retryAfter?: number | null } = {},
  ) {
    super(message);
    this.name = 'PanelApiError';
    this.status = status;
    this.code = code;
    this.detail = options.detail ?? '';
    this.errors = options.errors ?? [];
    this.retryAfter = options.retryAfter ?? null;
  }
}

export function resolveNextPath(next: string | null, role: PanelRole): string {
  const fallback = role === 'admin' ? '/admin/' : '/review/';
  if (!next) return fallback;
  const pathname = next.startsWith('/') && !next.startsWith('//') ? next.split(/[?#]/, 1)[0] : '';
  const isAdminPath = pathname === '/admin' || pathname === '/admin/' || pathname.startsWith('/admin/');
  const isReviewPath = pathname === '/review' || pathname === '/review/' || pathname.startsWith('/review/');
  if (isAdminPath) return role === 'admin' ? next : '/review/';
  if (isReviewPath) return next;
  return fallback;
}

export function formatDateTime(value: unknown): string {
  if (typeof value !== 'string' || value === '') return 'Sin dato';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  try {
    return date.toLocaleString('es-CO', { dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return value;
  }
}

export function formatDate(value: unknown): string {
  if (typeof value !== 'string' || value === '') return 'Sin dato';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  try {
    return date.toLocaleDateString('es-CO', { day: 'numeric', month: 'short', year: 'numeric' });
  } catch {
    return value;
  }
}

export function formatNumber(value: unknown): string {
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(number)) return '0';
  try {
    return new Intl.NumberFormat('es-CO').format(number);
  } catch {
    return String(number);
  }
}

export function formatCoord(value: unknown): string {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? number.toFixed(6) : 'Sin dato';
}

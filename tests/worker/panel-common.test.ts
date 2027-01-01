import { describe, expect, it } from 'vitest';
import {
  actorLabel,
  eventLabel,
  formatWait,
  invitationStatusLabel,
  permissionsLabel,
  problemMessage,
  reasonLabel,
  resolveNextPath,
  roleFromScopes,
  roleLabel,
  statusLabel,
} from '../../src/panel-logic.ts';

describe('panel labels', () => {
  it('maps roles, states and unknown values to Spanish labels', () => {
    expect(roleLabel('admin')).toBe('Administrador');
    expect(roleLabel('reviewer')).toBe('Revisor');
    expect(roleLabel('x')).toBe('x');
    expect(statusLabel('pending')).toBe('Pendiente');
    expect(statusLabel('duplicate')).toBe('Duplicado');
    expect(invitationStatusLabel('active')).toBe('Pendiente');
    expect(invitationStatusLabel('revoked')).toBe('Revocada');
    expect(reasonLabel('off_topic')).toBe('Fuera de alcance');
    expect(eventLabel('contact_viewed')).toBe('Contacto consultado');
    expect(eventLabel('compacted')).toBe('Compactado');
  });

  it('derives roles from scopes with admin precedence', () => {
    expect(roleFromScopes(['keys:admin'])).toBe('admin');
    expect(roleFromScopes(['moderation:read', 'moderation:write'])).toBe('reviewer');
    expect(roleFromScopes(['trees:write'])).toBe('collaborator');
    expect(roleFromScopes([])).toBe('collaborator');
  });

  it('shortens key actors in history and labels permissions for the keys table', () => {
    expect(actorLabel('a84e28b4ac2b9b21')).toBe('Clave a84e28b4…');
    expect(actorLabel('short')).toBe('Clave short');
    expect(actorLabel('public')).toBe('Público');
    expect(actorLabel('system')).toBe('Sistema');
    expect(actorLabel('bootstrap')).toBe('Bootstrap');
    expect(permissionsLabel(['trees:write'])).toBe('Aportes');
    expect(permissionsLabel(['moderation:read', 'moderation:write'])).toBe('Moderación');
    expect(permissionsLabel(['trees:write', 'moderation:write', 'submissions:contact', 'export:read', 'keys:admin'])).toBe(
      'Aportes, Moderación, Contacto, Exportar, Claves',
    );
    expect(permissionsLabel([])).toBe('Sin permisos');
  });
});

describe('panel problem messages', () => {
  it('formats wait times', () => {
    expect(formatWait(null)).toBe('unos minutos');
    expect(formatWait(0)).toBe('unos minutos');
    expect(formatWait(12.2)).toBe('13 s');
    expect(formatWait(60)).toBe('1 min');
    expect(formatWait(125)).toBe('2 min 5 s');
  });

  it('maps network, auth, rate limit and server errors to Spanish copy', () => {
    expect(problemMessage(0, '', '', null)).toContain('No se pudo conectar');
    expect(problemMessage(401, 'invalid_api_key', '', null)).toBe(
      'La clave de API no es válida, expiró o fue revocada.',
    );
    expect(problemMessage(401, 'invalid_session', '', null)).toBe(
      'Tu sesión expiró o no es válida. Vuelve a entrar.',
    );
    expect(problemMessage(403, 'insufficient_scope', 'Esta clave no tiene acceso a los paneles.', null)).toBe(
      'Esta clave no tiene acceso a los paneles.',
    );
    expect(problemMessage(403, 'csrf_failed', '', null)).toContain('Recarga la página');
    expect(problemMessage(429, 'rate_limited', '', 30)).toBe('Demasiadas peticiones. Reintenta en 30 s.');
    expect(problemMessage(503, '', '', 5)).toBe('El servicio está saturado. Reintenta en 5 s.');
    expect(problemMessage(500, '', '', null)).toBe('Error interno del servidor. Inténtalo más tarde.');
    expect(problemMessage(409, 'invalid_transition', '', null)).toContain('El estado cambió');
    expect(problemMessage(422, 'validation_failed', '', null, [{ field: 'label', message: 'Etiqueta requerida.' }])).toBe(
      'Etiqueta requerida.',
    );
  });
});

describe('panel next path resolution', () => {
  it('keeps only same-origin panel paths and respects role', () => {
    expect(resolveNextPath(null, 'admin')).toBe('/admin/');
    expect(resolveNextPath(null, 'reviewer')).toBe('/review/');
    expect(resolveNextPath('/admin/#keys', 'admin')).toBe('/admin/#keys');
    expect(resolveNextPath('/admin/#keys', 'reviewer')).toBe('/review/');
    expect(resolveNextPath('/review/?status=all', 'admin')).toBe('/review/?status=all');
    expect(resolveNextPath('/review/', 'reviewer')).toBe('/review/');
    expect(resolveNextPath('/aportar/', 'admin')).toBe('/admin/');
    expect(resolveNextPath('//evil.example/admin/', 'admin')).toBe('/admin/');
    expect(resolveNextPath('https://evil.example/admin/', 'admin')).toBe('/admin/');
    expect(resolveNextPath('/administrator', 'admin')).toBe('/admin/');
    expect(resolveNextPath('/reviewing', 'reviewer')).toBe('/review/');
  });
});

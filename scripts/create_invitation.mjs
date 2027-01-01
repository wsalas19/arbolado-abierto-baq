#!/usr/bin/env node
// Crea una invitación de un solo uso para /aportar/ usando una clave admin.
// Uso: node scripts/create_invitation.mjs --label "Equipo norte" [opciones]
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const DEFAULT_ENVIRONMENT = 'prod';
export const PROD_BASE_URL = 'https://arboladoabiertobq.wsalas.com';
export const DEV_BASE_URL = 'https://arbolado-abierto-baq-dev.wsalas.workers.dev';
export const ENV_PRESETS = {
  prod: { baseUrl: PROD_BASE_URL, envFile: '.secrets/admin-key.env' },
  dev: { baseUrl: DEV_BASE_URL, envFile: '.secrets/admin-key-dev.env' },
};
export const DEFAULT_BASE_URL = ENV_PRESETS.prod.baseUrl;
export const DEFAULT_ENV_FILE = ENV_PRESETS.prod.envFile;
export const DEFAULT_EXPIRES_DAYS = 7;
export const DEFAULT_KEY_DAYS = 90;
export const MAX_EXPIRES_DAYS = 30;
export const MAX_KEY_DAYS = 365;
export const REQUEST_TIMEOUT_MS = 15000;

const HELP_TEXT = `Uso: node scripts/create_invitation.mjs --label <texto> [opciones]

Crea una invitación de un solo uso para /aportar/ (POST /api/v1/admin/invitations)
con una clave admin (AABQ_ADMIN_KEY). El token y el enlace se muestran una sola vez.

Opciones:
  --label <texto>       Etiqueta de la invitación (obligatoria, 1..80 caracteres)
  --role <rol>          collaborator (aporta en /aportar/, por defecto) o reviewer (canjea en /login/ y modera en /review/)
  --env <prod|dev>      Entorno objetivo (por defecto: ${DEFAULT_ENVIRONMENT}).
                        prod: ${ENV_PRESETS.prod.baseUrl}, ${ENV_PRESETS.prod.envFile}
                        dev:  ${ENV_PRESETS.dev.baseUrl}, ${ENV_PRESETS.dev.envFile}
  --expires-days <n>    Días hasta que caduca la invitación, 1..${MAX_EXPIRES_DAYS} (por defecto: ${DEFAULT_EXPIRES_DAYS})
  --key-days <n>        Días de vigencia de la clave emitida, 1..${MAX_KEY_DAYS} (por defecto: ${DEFAULT_KEY_DAYS})
  --base-url <url>      URL base de la API (por defecto según --env: ${PROD_BASE_URL} / ${DEV_BASE_URL})
  --env-file <path>     Archivo del que leer AABQ_ADMIN_KEY si no está en el entorno
                        (por defecto según --env: ${ENV_PRESETS.prod.envFile} / ${ENV_PRESETS.dev.envFile})
  --json                Imprime solo la respuesta JSON (incluye token y url)
  --dry-run             Valida argumentos y clave, y muestra la petición sanitizada sin red
  -h, --help            Muestra esta ayuda

Seguridad:
  - La clave admin nunca se imprime ni se envía a otro sitio que no sea la API.
  - El token de invitación y el enlace se muestran una sola vez; compártelos por un canal privado.
  - .secrets/ y .dev.vars.* están en .gitignore; nunca subas secretos al repo.
  - Cada entorno (prod/dev) usa secretos y clave admin independientes.
  - --dry-run no hace red; úsalo para revisar la petición antes de ejecutar.

Ejemplos:
  node scripts/create_invitation.mjs --label "Equipo norte"
  node scripts/create_invitation.mjs --label "Revisora" --role reviewer
  node scripts/create_invitation.mjs --env dev --label "Prueba dev"
  node scripts/create_invitation.mjs --label "Colaborador" --expires-days 3 --key-days 30
  node scripts/create_invitation.mjs --label "Prueba" --dry-run
  node scripts/create_invitation.mjs --label "Script" --json
`;

class CliError extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.exitCode = exitCode;
  }
}

export function parseDotenv(text) {
  const values = new Map();
  const clean = text.replace(/^\uFEFF/, '');
  for (const rawLine of clean.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;
    line = line.replace(/^export\s+/, '');
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    if (key) values.set(key, value);
  }
  return values;
}

export async function resolveAdminKey({ env = process.env, envFile }) {
  const fromEnv = typeof env.AABQ_ADMIN_KEY === 'string' ? env.AABQ_ADMIN_KEY.trim() : '';
  if (fromEnv !== '') return { secret: fromEnv, source: 'entorno (AABQ_ADMIN_KEY)' };

  let content;
  try {
    content = await readFile(envFile, 'utf8');
  } catch (error) {
    const reason = error && typeof error.code === 'string' ? error.code : error.message;
    throw new CliError(
      `No se encontró AABQ_ADMIN_KEY en el entorno y no se pudo leer "${envFile}" (${reason}).\n` +
        'Genera la clave admin con scripts/create_admin_key.mjs o indica un --env-file válido.',
    );
  }
  const value = parseDotenv(content).get('AABQ_ADMIN_KEY');
  if (typeof value !== 'string' || value.trim() === '') {
    throw new CliError(
      `AABQ_ADMIN_KEY no está definido en el entorno ni en "${envFile}".\n` +
        'Agrégalo a ese archivo (formato AABQ_ADMIN_KEY=...) o expórtalo en tus variables de entorno.',
    );
  }
  return { secret: value.trim(), source: `archivo ${envFile}` };
}

export function parseCliArgs(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: false,
      strict: true,
      options: {
        label: { type: 'string' },
        role: { type: 'string', default: 'collaborator' },
        env: { type: 'string', default: DEFAULT_ENVIRONMENT },
        'expires-days': { type: 'string', default: String(DEFAULT_EXPIRES_DAYS) },
        'key-days': { type: 'string', default: String(DEFAULT_KEY_DAYS) },
        'base-url': { type: 'string' },
        'env-file': { type: 'string' },
        json: { type: 'boolean', default: false },
        'dry-run': { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (error) {
    throw new CliError(`Argumentos inválidos: ${error.message}\nUsa --help para ver las opciones.`);
  }
  const values = parsed.values;
  if (values.help) return { help: true };

  const label = (values.label ?? '').trim();
  if (label === '') throw new CliError('--label es obligatorio y no puede estar vacío.');
  if (Array.from(label).length > 80) throw new CliError('--label no puede superar 80 caracteres.');

  const role = String(values.role ?? '').trim();
  if (role !== 'collaborator' && role !== 'reviewer') {
    throw new CliError("--role debe ser 'collaborator' o 'reviewer'.");
  }

  const parseRange = (raw, name, min, max) => {
    const text = String(raw).trim();
    if (!/^\d+$/.test(text)) {
      throw new CliError(`${name} debe ser un entero entre ${min} y ${max}.`);
    }
    const value = Number(text);
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new CliError(`${name} debe ser un entero entre ${min} y ${max}.`);
    }
    return value;
  };
  const expiresDays = parseRange(values['expires-days'], '--expires-days', 1, MAX_EXPIRES_DAYS);
  const keyDays = parseRange(values['key-days'], '--key-days', 1, MAX_KEY_DAYS);

  const environment = String(values.env ?? '').trim();
  if (!Object.prototype.hasOwnProperty.call(ENV_PRESETS, environment)) {
    throw new CliError("--env debe ser 'prod' o 'dev'.");
  }
  const preset = ENV_PRESETS[environment];

  const rawBaseUrl = String(values['base-url'] ?? preset.baseUrl).trim();
  let baseUrl;
  try {
    const url = new URL(rawBaseUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error('protocolo no soportado');
    }
    baseUrl = url.toString().replace(/\/+$/, '');
  } catch {
    throw new CliError(`--base-url inválido: "${rawBaseUrl}". Debe ser una URL http(s) válida.`);
  }

  const envFile = String(values['env-file'] ?? preset.envFile).trim();
  if (envFile === '') throw new CliError('--env-file no puede estar vacío.');

  return {
    help: false,
    environment,
    label,
    role,
    expiresDays,
    keyDays,
    baseUrl,
    endpoint: `${baseUrl}/api/v1/admin/invitations`,
    envFile,
    json: Boolean(values.json),
    dryRun: Boolean(values['dry-run']),
  };
}

export function buildRequestBody({ label, role, expiresDays, keyDays }) {
  return {
    label,
    role: role ?? 'collaborator',
    expires_in_days: expiresDays,
    key_valid_days: keyDays,
  };
}

function problemSummary(data, rawText) {
  if (data && typeof data === 'object') {
    const code = typeof data.code === 'string' ? data.code : '';
    const detail = typeof data.detail === 'string' ? data.detail : '';
    const title = typeof data.title === 'string' ? data.title : '';
    const errors = Array.isArray(data.errors)
      ? data.errors
          .map((item) => {
            const field = item && typeof item.field === 'string' ? item.field : '';
            const message = item && typeof item.message === 'string' ? item.message : '';
            return [field, message].filter(Boolean).join(': ');
          })
          .filter(Boolean)
      : [];
    const parts = [detail || title || 'Sin detalle'];
    if (code) parts.push(`código: ${code}`);
    if (errors.length > 0) parts.push(errors.join('; '));
    return { code, text: parts.join('; ') };
  }
  const snippet = (rawText || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  return { code: '', text: snippet || 'Respuesta sin cuerpo JSON' };
}

function printInvitation(data, baseUrl) {
  const token = typeof data.token === 'string' ? data.token : '';
  const role = data.role === 'reviewer' ? 'reviewer' : 'collaborator';
  const fallbackPath = role === 'reviewer' ? '/login/' : '/aportar/';
  const url =
    typeof data.url === 'string' && data.url !== ''
      ? data.url
      : token
        ? `${baseUrl}${fallbackPath}#invitacion=${token}`
        : '';
  const expiresAt = data.expires_at ?? 'sin dato';
  const keyValidDays = data.key_valid_days ?? 'sin dato';
  console.log('Invitación creada correctamente.');
  console.log('');
  console.log('ADVERTENCIA: el enlace y el token se muestran una sola vez; compártelos por un canal privado.');
  console.log('');
  console.log('Enlace de invitación:');
  console.log(url || '(no informado)');
  console.log('');
  console.log('Token:');
  console.log(token || '(no informado)');
  console.log('');
  console.log('Metadatos:');
  console.log(`  id:             ${data.id ?? '(no informado)'}`);
  console.log(`  label:          ${data.label ?? '(no informado)'}`);
  console.log(`  role:           ${role}`);
  console.log(`  created_at:     ${data.created_at ?? '(no informado)'}`);
  console.log(`  expires_at:     ${expiresAt}`);
  console.log(`  key_valid_days: ${keyValidDays}`);
  console.log(`  status:         ${data.status ?? '(no informado)'}`);
  console.log('');
  console.log(
    role === 'reviewer'
      ? 'La clave que se emita al canjearla tendrá scopes moderation:read y moderation:write, tier trusted.'
      : 'La clave que se emita al canjearla tendrá scope trees:write, tier collaborator.',
  );
}

export async function main(argv = process.argv.slice(2), { env = process.env } = {}) {
  let options;
  try {
    options = parseCliArgs(argv);
  } catch (error) {
    if (error instanceof CliError) {
      console.error(`Error: ${error.message}`);
      return error.exitCode;
    }
    throw error;
  }
  if (options.help) {
    console.log(HELP_TEXT);
    return 0;
  }

  let admin;
  try {
    admin = await resolveAdminKey({ env, envFile: options.envFile });
  } catch (error) {
    if (error instanceof CliError) {
      console.error(`Error: ${error.message}`);
      return error.exitCode;
    }
    throw error;
  }

  const body = buildRequestBody(options);
  const bodyText = JSON.stringify(body, null, 2);

  if (options.dryRun) {
    if (options.json) {
      console.log(
        JSON.stringify(
          {
            dry_run: true,
            method: 'POST',
            url: options.endpoint,
            headers: {
              Authorization: 'Bearer <AABQ_ADMIN_KEY hidden>',
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            body,
          },
          null,
          2,
        ),
      );
      return 0;
    }
    console.log('Dry run: no se hará ninguna petición de red.');
    console.log(`Clave admin: presente (${admin.source}); valor oculto.`);
    console.log(`POST ${options.endpoint}`);
    console.log('Authorization: Bearer <AABQ_ADMIN_KEY hidden>');
    console.log('Content-Type: application/json');
    console.log('Accept: application/json');
    console.log('');
    console.log(bodyText);
    return 0;
  }

  let response;
  try {
    response = await fetch(options.endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${admin.secret}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    const cause = error && error.cause;
    const code = cause && typeof cause.code === 'string' ? cause.code : '';
    const reason =
      error && error.name === 'TimeoutError'
        ? `tiempo de espera agotado (${REQUEST_TIMEOUT_MS / 1000} s)`
        : [error.message, code].filter(Boolean).join(' / ');
    console.error(`Error de red al llamar a ${options.endpoint}: ${reason || 'sin detalle'}.`);
    console.error('Revisa tu conexión, el --base-url y vuelve a intentarlo.');
    return 1;
  }

  let rawText = '';
  try {
    rawText = await response.text();
  } catch {
    rawText = '';
  }
  let data = null;
  if (rawText.trim() !== '') {
    try {
      data = JSON.parse(rawText);
    } catch {
      data = null;
    }
  }
  const problem = problemSummary(data, rawText);

  if (response.status === 200 || response.status === 201) {
    if (!data || typeof data !== 'object' || typeof data.token !== 'string' || data.token === '') {
      console.error('El servidor respondió con éxito pero no devolvió token/url; no se creó una invitación utilizable.');
      return 1;
    }
    if (options.json) {
      process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
    } else {
      printInvitation(data, options.baseUrl);
    }
    return 0;
  }

  if (response.status === 401) {
    console.error(
      `La clave admin (AABQ_ADMIN_KEY) no es válida, expiró o fue revocada (401 ${problem.code || 'invalid_api_key'}). ` +
        `Revisa el secreto en ${admin.source}.`,
    );
    return 1;
  }
  if (response.status === 403) {
    console.error(`La clave admin no tiene permiso para crear invitaciones (403): ${problem.text}`);
    console.error('Se requiere una clave con scope keys:admin.');
    return 1;
  }
  if (response.status === 429) {
    const retryAfter = response.headers.get('retry-after');
    const wait = retryAfter ? ` Reintenta en ${retryAfter} s.` : ' Reintenta más tarde.';
    console.error(`Demasiadas peticiones (429 ${problem.code || 'rate_limited'}).${wait}`);
    return 1;
  }
  if (response.status === 422 || response.status === 400) {
    console.error(`Solicitud inválida (${response.status}): ${problem.text}`);
    return 1;
  }
  console.error(`Error HTTP ${response.status}: ${problem.text}`);
  return 1;
}

function isDirectRun() {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(resolve(entry)).href;
}

if (isDirectRun()) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(`Error inesperado: ${error?.message ?? String(error)}`);
      process.exitCode = 1;
    },
  );
}

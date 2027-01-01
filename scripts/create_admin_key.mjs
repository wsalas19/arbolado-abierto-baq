#!/usr/bin/env node
// Crea la primera API key admin canjeando ADMIN_BOOTSTRAP_KEY en el entorno elegido.
// Uso: node scripts/create_admin_key.mjs --help
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const DEFAULT_ENVIRONMENT = 'prod';
export const PROD_BASE_URL = 'https://arboladoabiertobq.wsalas.com';
export const DEV_BASE_URL = 'https://arbolado-abierto-baq-dev.wsalas.workers.dev';
export const ENV_PRESETS = {
  prod: { baseUrl: PROD_BASE_URL, envFile: '.dev.vars.prod', out: '.secrets/admin-key.env' },
  dev: { baseUrl: DEV_BASE_URL, envFile: '.dev.vars.dev', out: '.secrets/admin-key-dev.env' },
};
export const DEFAULT_BASE_URL = ENV_PRESETS.prod.baseUrl;
export const DEFAULT_ENV_FILE = ENV_PRESETS.prod.envFile;
export const DEFAULT_OUT = ENV_PRESETS.prod.out;
export const DEFAULT_EXPIRES_DAYS = 365;
export const MAX_EXPIRES_DAYS = 3650;
export const REQUEST_TIMEOUT_MS = 15000;
export const ADMIN_SCOPES = [
  'trees:write',
  'moderation:read',
  'moderation:write',
  'submissions:contact',
  'export:read',
  'export:write',
  'keys:admin',
];

const HELP_TEXT = `Uso: node scripts/create_admin_key.mjs [opciones]

Crea la primera API key admin (tier trusted, todos los scopes) canjeando
ADMIN_BOOTSTRAP_KEY en POST /api/v1/admin/keys. El bootstrap solo funciona
mientras no exista ninguna API key en el entorno elegido.

Opciones:
  --env <prod|dev>     Entorno objetivo (por defecto: ${DEFAULT_ENVIRONMENT}).
                       prod: ${ENV_PRESETS.prod.baseUrl}, ${ENV_PRESETS.prod.envFile}, ${ENV_PRESETS.prod.out}
                       dev:  ${ENV_PRESETS.dev.baseUrl}, ${ENV_PRESETS.dev.envFile}, ${ENV_PRESETS.dev.out}
  --env-file <path>    Archivo del que leer ADMIN_BOOTSTRAP_KEY si no está en el entorno
                       (por defecto según --env: ${ENV_PRESETS.prod.envFile} / ${ENV_PRESETS.dev.envFile})
  --base-url <url>     URL base de la API (por defecto según --env: ${PROD_BASE_URL} / ${DEV_BASE_URL})
  --label <str>        Etiqueta de la clave (por defecto: admin-AAAA-MM-DD, fecha UTC)
  --expires-days <n>   Días hasta el vencimiento, 1..${MAX_EXPIRES_DAYS} (por defecto: ${DEFAULT_EXPIRES_DAYS})
  --no-expiry          Sin vencimiento (envía expires_at: null)
  --out <path>         Archivo de salida (por defecto según --env: ${ENV_PRESETS.prod.out} / ${ENV_PRESETS.dev.out})
  --no-save            No guardar la clave en archivo (solo mostrarla)
  --dry-run            Validar y mostrar la petición sanitizada sin hacer red
  -h, --help           Muestra esta ayuda

Seguridad:
  - La clave se muestra una sola vez; no se puede recuperar después.
  - ADMIN_BOOTSTRAP_KEY nunca se imprime ni se guarda; no lo compartas.
  - .secrets/ y .dev.vars.* están en .gitignore; nunca subas secretos al repo.
  - Cada entorno (prod/dev) usa secretos y clave admin independientes.
  - Solo para entornos nuevos: prod/dev ya tienen ADMIN_BOOTSTRAP_KEY retirado del Worker y del binding.
  - Tras crear la primera clave, elimina ADMIN_BOOTSTRAP_KEY del Worker y de cloudflare.config.ts.
  - --dry-run no hace red; úsalo para revisar la petición antes de ejecutar.

Ejemplos:
  node scripts/create_admin_key.mjs --dry-run
  node scripts/create_admin_key.mjs --env dev --dry-run
  node scripts/create_admin_key.mjs --env dev
  node scripts/create_admin_key.mjs --label admin-wsalas --no-save
  ADMIN_BOOTSTRAP_KEY=... node scripts/create_admin_key.mjs --env-file /ruta/.dev.vars.dev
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

export async function resolveBootstrapKey({ env = process.env, envFile }) {
  const fromEnv = typeof env.ADMIN_BOOTSTRAP_KEY === 'string' ? env.ADMIN_BOOTSTRAP_KEY.trim() : '';
  if (fromEnv !== '') return { secret: fromEnv, source: 'entorno (ADMIN_BOOTSTRAP_KEY)' };

  let content;
  try {
    content = await readFile(envFile, 'utf8');
  } catch (error) {
    const reason = error && typeof error.code === 'string' ? error.code : error.message;
    throw new CliError(
      `No se encontró ADMIN_BOOTSTRAP_KEY en el entorno y no se pudo leer "${envFile}" (${reason}).\n` +
        'Define ADMIN_BOOTSTRAP_KEY o indica un --env-file válido (por ejemplo .dev.vars.dev o .dev.vars.prod).',
    );
  }
  const value = parseDotenv(content).get('ADMIN_BOOTSTRAP_KEY');
  if (typeof value !== 'string' || value.trim() === '') {
    throw new CliError(
      `ADMIN_BOOTSTRAP_KEY no está definido en el entorno ni en "${envFile}".\n` +
        'Agrégalo a ese archivo (formato ADMIN_BOOTSTRAP_KEY=...) o expórtalo en tus variables de entorno.',
    );
  }
  return { secret: value.trim(), source: `archivo ${envFile}` };
}

export function parseCliArgs(argv, now = new Date()) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: false,
      strict: true,
      options: {
        env: { type: 'string', default: DEFAULT_ENVIRONMENT },
        'env-file': { type: 'string' },
        'base-url': { type: 'string' },
        label: { type: 'string' },
        'expires-days': { type: 'string', default: String(DEFAULT_EXPIRES_DAYS) },
        'no-expiry': { type: 'boolean', default: false },
        out: { type: 'string' },
        'no-save': { type: 'boolean', default: false },
        'dry-run': { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (error) {
    throw new CliError(`Argumentos inválidos: ${error.message}\nUsa --help para ver las opciones.`);
  }
  const values = parsed.values;
  if (values.help) return { help: true };

  const environment = String(values.env ?? '').trim();
  if (!Object.prototype.hasOwnProperty.call(ENV_PRESETS, environment)) {
    throw new CliError("--env debe ser 'prod' o 'dev'.");
  }
  const preset = ENV_PRESETS[environment];

  const envFile = String(values['env-file'] ?? preset.envFile).trim();
  if (envFile === '') throw new CliError('--env-file no puede estar vacío.');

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

  const defaultLabel = `admin-${now.toISOString().slice(0, 10)}`;
  const label = (values.label ?? defaultLabel).trim();
  if (label === '') throw new CliError('--label no puede estar vacío.');
  if (Array.from(label).length > 80) {
    throw new CliError('--label no puede superar 80 caracteres.');
  }

  let expiresDays = DEFAULT_EXPIRES_DAYS;
  if (!values['no-expiry']) {
    const rawDays = String(values['expires-days']).trim();
    if (!/^\d+$/.test(rawDays)) {
      throw new CliError('--expires-days debe ser un entero entre 1 y 3650.');
    }
    expiresDays = Number(rawDays);
    if (!Number.isInteger(expiresDays) || expiresDays < 1 || expiresDays > MAX_EXPIRES_DAYS) {
      throw new CliError('--expires-days debe ser un entero entre 1 y 3650.');
    }
  }

  const out = String(values.out ?? preset.out).trim();
  if (out === '') throw new CliError('--out no puede estar vacío.');

  return {
    help: false,
    environment,
    envFile,
    baseUrl,
    endpoint: `${baseUrl}/api/v1/admin/keys`,
    label,
    expiresDays,
    noExpiry: Boolean(values['no-expiry']),
    out,
    noSave: Boolean(values['no-save']),
    dryRun: Boolean(values['dry-run']),
  };
}

export function buildRequestBody({ label, expiresDays, noExpiry, now = new Date() }) {
  return {
    label,
    scopes: [...ADMIN_SCOPES],
    tier: 'trusted',
    expires_at: noExpiry
      ? null
      : new Date(now.getTime() + expiresDays * 24 * 60 * 60 * 1000).toISOString(),
  };
}

function problemSummary(data, rawText) {
  if (data && typeof data === 'object') {
    const code = typeof data.code === 'string' ? data.code : '';
    const detail = typeof data.detail === 'string' ? data.detail : '';
    const title = typeof data.title === 'string' ? data.title : '';
    const parts = [detail || title || 'Sin detalle'];
    if (code) parts.push(`código: ${code}`);
    return { code, text: parts.join('; ') };
  }
  const snippet = (rawText || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  return { code: '', text: snippet || 'Respuesta sin cuerpo JSON' };
}

function printMetadata(key) {
  const scopes = Array.isArray(key.scopes) ? key.scopes.join(', ') : '';
  const expiresAt = key.expires_at === null || key.expires_at === undefined ? 'sin vencimiento' : String(key.expires_at);
  console.log('Metadatos de la clave:');
  console.log(`  key_id:     ${key.key_id ?? '(no informado)'}`);
  console.log(`  label:      ${key.label ?? '(no informado)'}`);
  console.log(`  tier:       ${key.tier ?? '(no informado)'}`);
  console.log(`  scopes:     ${scopes || '(no informados)'}`);
  console.log(`  created_at: ${key.created_at ?? '(no informado)'}`);
  console.log(`  expires_at: ${expiresAt}`);
}

async function saveKeyFile(outPath, apiKey, key) {
  await mkdir(dirname(outPath), { recursive: true });
  const comment = [
    `key_id=${key.key_id ?? 'unknown'}`,
    `created_at=${key.created_at ?? 'unknown'}`,
    `expires_at=${key.expires_at === null || key.expires_at === undefined ? 'null' : key.expires_at}`,
  ].join(' ');
  const content = `AABQ_ADMIN_KEY=${apiKey}\n# ${comment}\n`;
  await writeFile(outPath, content, { encoding: 'utf8', mode: 0o600 });
  if (process.platform !== 'win32') {
    try {
      await chmod(outPath, 0o600);
    } catch {
      // permisos best-effort en POSIX
    }
  }
}

export async function main(argv = process.argv.slice(2), { env = process.env, now = new Date() } = {}) {
  let options;
  try {
    options = parseCliArgs(argv, now);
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

  let bootstrap;
  try {
    bootstrap = await resolveBootstrapKey({ env, envFile: options.envFile });
  } catch (error) {
    if (error instanceof CliError) {
      console.error(`Error: ${error.message}`);
      return error.exitCode;
    }
    throw error;
  }

  const body = buildRequestBody({
    label: options.label,
    expiresDays: options.expiresDays,
    noExpiry: options.noExpiry,
    now,
  });
  const bodyText = JSON.stringify(body, null, 2);

  if (options.dryRun) {
    console.log('Dry run: no se hará ninguna petición de red.');
    console.log(`Secreto de bootstrap: presente (${bootstrap.source}); valor oculto.`);
    console.log(`POST ${options.endpoint}`);
    console.log('Authorization: Bearer <ADMIN_BOOTSTRAP_KEY hidden>');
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
        Authorization: `Bearer ${bootstrap.secret}`,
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
    const apiKey =
      data && typeof data.api_key === 'string'
        ? data.api_key
        : data && data.key && typeof data.key.api_key === 'string'
          ? data.key.api_key
          : '';
    if (apiKey === '') {
      console.error('El servidor respondió con éxito pero no devolvió api_key; no se guardó nada.');
      return 1;
    }
    const key =
      data && typeof data.key === 'object' && data.key !== null
        ? data.key
        : (data ?? {});
    console.log('Clave admin creada correctamente.');
    console.log('');
    console.log('ADVERTENCIA: esta clave se muestra una sola vez y no se puede recuperar.');
    console.log('Cópiala ahora y guárdala en un lugar seguro; no la compartas ni la subas al repo.');
    console.log('');
    console.log(apiKey);
    console.log('');
    printMetadata(key);

    if (options.noSave) {
      console.log('');
      console.log('--no-save: no se escribió ningún archivo.');
    } else {
      try {
        await saveKeyFile(options.out, apiKey, key);
        console.log('');
        console.log(`Clave guardada en ${options.out} (AABQ_ADMIN_KEY=...; permisos 600 en POSIX).`);
        console.log('.secrets/ está en .gitignore: no subas este archivo al repositorio.');
      } catch (error) {
        console.error('');
        console.error(`No se pudo guardar la clave en ${options.out}: ${error.message}`);
        console.error('La clave se mostró arriba y ya no se volverá a mostrar; cópiala manualmente.');
        return 1;
      }
    }
    console.log('');
    console.log('Siguiente paso: crea las claves de invitación/moderación con esta clave admin');
    console.log('(ver docs/API_OPERATIONS.md). Si es un entorno nuevo, elimina ADMIN_BOOTSTRAP_KEY del Worker y del binding.');
    return 0;
  }

  if (response.status === 403 && problem.code === 'bootstrap_disabled') {
    console.error('El bootstrap está deshabilitado: ya existe al menos una API key.');
    console.error(
      'Para crear otra clave usa una clave admin existente contra POST /api/v1/admin/keys ' +
        '(ejemplos con curl en docs/API_OPERATIONS.md) o la UI de administración.',
    );
    return 2;
  }
  if (response.status === 401) {
    console.error(
      `ADMIN_BOOTSTRAP_KEY no coincide con el del entorno ${options.environment} (401 invalid_api_key). ` +
        `Revisa el secreto en ${bootstrap.source} y vuelve a intentarlo.`,
    );
    return 1;
  }
  const retryAfter = response.headers.get('retry-after');
  const extra = retryAfter ? ` Reintenta en ${retryAfter} s.` : '';
  console.error(`Error HTTP ${response.status}: ${problem.text}.${extra}`);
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

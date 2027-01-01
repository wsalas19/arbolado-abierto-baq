import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './worker/index.ts' with { type: 'cf-worker' };

const PROD_ORIGIN = 'https://arboladoabiertobq.wsalas.com';
const DEV_ORIGIN = 'https://arbolado-abierto-baq-dev.wsalas.workers.dev';

export default defineConfig(({ mode }) => {
  const isProd = mode === 'production';
  return {
    worker: {
      name: isProd ? 'arbolado-abierto-baq' : 'arbolado-abierto-baq-dev',
      compatibilityDate: '2026-12-25',
      entrypoint,
      ...(isProd ? { domains: ['arboladoabiertobq.wsalas.com'] } : {}),
      workersDev: !isProd,
      assets: {
        // Only state-changing/health routes reach the Worker. Everything else
        // (/api/v1/index.json, tiles, species, barrios, /censo/*) is served by assets.
        runWorkerFirst: [
          '/api/v1/health',
          '/api/v1/additions',
          '/api/v1/submissions',
          '/api/v1/submissions/*',
          '/api/v1/invitations/exchange',
          '/api/v1/session',
          '/api/v1/admin/*',
          '/login',
          '/login/*',
          '/review',
          '/review/*',
          '/admin',
          '/admin/*',
        ],
      },
      exports: {
        CensusStore: exports.durableObject({ storage: 'sqlite' }),
      },
      env: {
        ASSETS: bindings.assets(),
        API_KEY_PEPPER: bindings.secret(),
        PII_KEY_V1: bindings.secret(),
        IP_HASH_SECRET: bindings.secret(),
        // Bootstrap retirado en prod/dev tras crear la primera clave admin.
        // Un entorno nuevo debe volver a declarar ADMIN_BOOTSTRAP_KEY: bindings.secret().
        CENSUS_INSTANCE: bindings.text(isProd ? 'prod' : 'dev'),
        CORS_ALLOWED_ORIGINS: bindings.text(isProd ? PROD_ORIGIN : DEV_ORIGIN),
      },
      observability: { enabled: true },
    },
  };
});

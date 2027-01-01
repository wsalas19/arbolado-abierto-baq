import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './worker/index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'arbolado-abierto-baq',
    compatibilityDate: '2026-12-25',
    entrypoint,
    domains: ['arboladoabiertobq.wsalas.com'],
    workersDev: false,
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
      ADMIN_BOOTSTRAP_KEY: bindings.secret(),
      CORS_ALLOWED_ORIGINS: bindings.text('https://arboladoabiertobq.wsalas.com'),
    },
    observability: { enabled: true },
  },
});

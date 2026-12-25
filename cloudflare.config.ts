import { defineConfig } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'arbolado-abierto-baq',
    compatibilityDate: '2026-12-25',
    // Assets-only Worker: no entrypoint, no runtime compute. Static files come from ./dist.
    domains: ['arboladoabiertobq.wsalas.com'],
    workersDev: false,
  },
});

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig, type Plugin } from 'vite';

/**
 * MapLibre 6 loads its worker with `new URL('./maplibre-gl-worker.mjs', import.meta.url)`.
 * Vite's dep pre-bundling cannot see that dynamic URL, so emit the worker beside the
 * production bundle with the exact filename it expects.
 */
function maplibreWorkerPlugin(): Plugin {
  const workerPath = fileURLToPath(
    new URL('./node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs', import.meta.url)
  );
  return {
    name: 'maplibre-worker-asset',
    apply: 'build',
    generateBundle() {
      if (this.environment.name !== 'client') return;
      this.emitFile({
        type: 'asset',
        fileName: 'assets/maplibre-gl-worker.mjs',
        source: readFileSync(workerPath),
      });
    },
  };
}

export default defineConfig({
  appType: 'mpa',
  server: { host: '127.0.0.1', port: 5173 },
  optimizeDeps: { exclude: ['maplibre-gl'] },
  plugins: [cloudflare(), maplibreWorkerPlugin()],
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1200,
  },
  environments: {
    // MPA inputs belong to the browser build only; the `ssr` environment is the Worker.
    client: {
      build: {
        rollupOptions: {
          input: {
            landing: fileURLToPath(new URL('./index.html', import.meta.url)),
            visor: fileURLToPath(new URL('./visor/index.html', import.meta.url)),
            privacidad: fileURLToPath(new URL('./privacidad/index.html', import.meta.url)),
            terminos: fileURLToPath(new URL('./terminos/index.html', import.meta.url)),
            aportar: fileURLToPath(new URL('./aportar/index.html', import.meta.url)),
            login: fileURLToPath(new URL('./login/index.html', import.meta.url)),
            review: fileURLToPath(new URL('./review/index.html', import.meta.url)),
            admin: fileURLToPath(new URL('./admin/index.html', import.meta.url)),
          },
        },
      },
    },
  },
});

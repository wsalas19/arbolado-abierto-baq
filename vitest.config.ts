import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

const TEST_PII_KEY_V1 = Buffer.alloc(32, 7).toString('base64url');

export default defineConfig({
  plugins: [
    cloudflareTest({
      config: true,
      miniflare: {
        bindings: {
          API_KEY_PEPPER: 'test-api-key-pepper-not-for-production',
          PII_KEY_V1: TEST_PII_KEY_V1,
          IP_HASH_SECRET: 'test-ip-hash-secret-not-for-production',
          ADMIN_BOOTSTRAP_KEY: 'aabq_test_bootstrap_not_for_production',
          CORS_ALLOWED_ORIGINS: 'https://arboladoabiertobq.wsalas.com',
        },
      },
    }),
  ],
  test: {
    include: ['tests/worker/**/*.test.ts'],
  },
});

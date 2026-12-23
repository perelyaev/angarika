import { defineConfig } from 'vitest/config';

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  test: {
    environment: 'jsdom',
    testTimeout: 20_000,
    hookTimeout: 20_000,
    globalSetup: './src/vitest.global-setup.ts',
  },
});

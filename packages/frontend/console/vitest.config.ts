import { defineConfig } from 'vitest/config';

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  test: {
    environment: 'node',
    // jsdom-панели монтируют React и делают несколько последовательных запросов;
    // на загруженной машине 5 с по умолчанию не хватает.
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});

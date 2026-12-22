import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    // Тесты гоняем по исходникам ядра, а не по dist: не нужно собирать core
    // перед каждым `pnpm test`, и падение ловится на актуальном коде.
    alias: {
      '@angarika/core': fileURLToPath(new URL('../core/src/index.ts', import.meta.url)),
    },
  },
});

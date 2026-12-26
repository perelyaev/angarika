import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // PGlite + concurrent package tests: первый claim под нагрузкой может
    // выйти за дефолтные 5 секунд, хотя очередь работает штатно.
    testTimeout: 20_000,
  },
});

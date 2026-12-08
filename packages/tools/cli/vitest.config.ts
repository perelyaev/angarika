import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Сборка CLI и реальных генераторов один раз до воркеров: e2e спавнят
    // dist/bin.js, поэтому артефакт должен быть свежим и собираться без гонок.
    globalSetup: ['./test/global-setup.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});

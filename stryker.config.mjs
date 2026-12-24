/**
 * Mutation testing: auth по умолчанию, core — отдельным запуском.
 *
 * Гоняется вручную (`pnpm mutation`), не в `verify`: мутанты в core дают
 * тысячи прогонов и на общих CI-раннерах это шумно. Порог не ломает сборку —
 * отчёт нужен как сигнал, а не как гейт.
 */
export default {
  plugins: ['@stryker-mutator/vitest-runner'],
  testRunner: 'vitest',
  vitest: {
    dir: 'packages/backend/auth',
    related: false,
  },
  mutate: ['packages/backend/auth/src/**/*.ts', '!packages/backend/auth/src/**/*.test.ts'],
  reporters: ['clear-text', 'progress'],
  coverageAnalysis: 'perTest',
  concurrency: 4,
  timeoutMS: 20_000,
  thresholds: { high: 90, low: 75, break: null },
  tempDirName: '.stryker-tmp',
};

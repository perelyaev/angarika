/**
 * Core-мутации: отдельный конфиг, потому что vitest.dir должен указывать на
 * core, а не на auth. CLI-флаги --mutate перекрывают друг друга и оставляли
 * zero-mutant прогон, поэтому область задаётся здесь.
 */
export default {
  plugins: ['@stryker-mutator/vitest-runner'],
  testRunner: 'vitest',
  vitest: {
    dir: 'packages/backend/core',
    related: false,
  },
  mutate: ['packages/backend/core/src/**/*.ts', '!packages/backend/core/src/**/*.test.ts'],
  reporters: ['clear-text', 'progress'],
  coverageAnalysis: 'perTest',
  concurrency: 2,
  timeoutMS: 30_000,
  thresholds: { high: 90, low: 75, break: null },
  tempDirName: '.stryker-tmp',
};

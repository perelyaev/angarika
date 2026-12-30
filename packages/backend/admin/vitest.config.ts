import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // scrypt-тесты тяжёлые: под общим `pnpm -r test` 5 с мало.
    testTimeout: 20_000,
  },
});

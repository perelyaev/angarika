import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // template/src/app.test.ts belongs to generated projects, not to the
    // scaffold package (their dependencies are not installed here).
    include: ['test/**/*.test.ts'],
  },
});

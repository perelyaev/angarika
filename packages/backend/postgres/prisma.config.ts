import { defineConfig, env } from 'prisma/config';

/**
 * Prisma CLI 7/8. Схема — только для интеграционных тестов адаптера:
 * runtime `@angarika/postgres` не импортирует сгенерированный клиент.
 */
export default defineConfig({
  schema: 'prisma/schema.prisma',
  datasource: {
    url: env('DATABASE_URL'),
  },
});

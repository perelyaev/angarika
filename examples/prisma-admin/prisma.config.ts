import { defineConfig } from 'prisma/config';

/**
 * Prisma CLI 7+.
 *
 * `DATABASE_URL` нужен только командам, которые ходят в базу (`db push`,
 * `migrate`). `prisma generate` работает без неё, поэтому переменная
 * подставляется лениво: иначе `typecheck` в чистом клоне падает на
 * `PrismaConfigEnvError` ещё до генерации клиента.
 */
export default defineConfig({
  schema: 'prisma/schema.prisma',
  datasource: {
    url: process.env['DATABASE_URL'] ?? 'postgres://postgres:postgres@127.0.0.1:5432/postgres',
  },
});

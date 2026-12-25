# Redis: RateLimitPort

`@angarika/redis` — fixed-window rate limit в Redis. Пакет не зависит от
Redis-драйвера: принимает node-redis v4 и ioredis через `eval`.

## Подключение

```ts
import { createClient } from 'redis';
import { createRedisRateLimit } from '@angarika/redis';

const client = createClient({ url: process.env.REDIS_URL });
await client.connect();

const limiter = createRedisRateLimit(client);
const result = await limiter.consume(`ip:${ctx.ip}`, {
  limit: 60,
  windowMs: 60_000,
});
```

`rateLimit` middleware из `@angarika/core` принимает любой `RateLimitPort`:

```ts
app.use(rateLimit({ port: limiter, limit: 60, windowMs: 60_000 }));
```

Форма `EVAL` определяется по клиенту: `status: string` — ioredis,
`isOpen`/`isReady: boolean` — node-redis, иначе ioredis. Обёрткам можно задать
явно: `createRedisRateLimit(client, { evalStyle: 'node-redis' })`.

## Гарантии

- окно хранится в Redis hash (`count`, `reset`); `EVAL` одной операцией
  проверяет лимит, инкрементирует и ставит TTL.
- `resetAt` — абсолютное время из `TIME` Redis; одинаково для всех запросов
  окна, без джиттера локальных часов. Middleware считает `Retry-After` от
  `Date.now()` приложения, поэтому часы должны быть синхронизированы (NTP).
- Отказ не увеличивает счётчик и не сдвигает окно.
- Префикс — `angarika:ratelimit:`; переопределяется `{ prefix }`.
- Общий счётчик для всех процессов приложения в одном Redis.

## Ограничения

- **Fixed window** допускает до 2× лимита на стыке окон; sliding window —
  отдельное решение.
- Клиент принадлежит приложению: адаптер не подключается и не закрывает
  соединение.
- При недоступном Redis поведение зависит от клиента (offline-очередь и
  ретраи ioredis); fail-open/fail-closed выбирает приложение.

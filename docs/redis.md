# Redis: StoragePort, RateLimitPort и очередь

`@angarika/redis` — KV-хранилище, rate limit и очередь в Redis. Пакет не
зависит от Redis-драйвера: принимает node-redis v4 и ioredis через `eval`.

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

## Очередь

```ts
import { createRedisQueue } from '@angarika/redis';

const queue = createRedisQueue(client, { visibilityTimeoutMs: 30_000 });
await queue.enqueue('mail.send', { to: 'user@example.com' });

const consumer = await queue.openConsumer(async (task) => {
  await sendMail(task.payload);
});
```

Захват, ack, nack, release, expiry и наблюдение — Lua `EVAL`; несколько
воркеров не берут одну задачу. Профиль at-least-once: ошибка handler-а даёт
retry с backoff, после `maxAttempts` — DLQ. `stats()`,
`dlqList({ limit, cursor })`, `dlqRequeue(id)`; requeue клонирует запись,
оригинал остаётся в журнале.

Все пять ключей очереди заключены в один hash-tag (`{queue}`), поэтому
`EVAL` работает и в Redis Cluster без `CROSSSLOT`; `queue`/`prefix` не должны
содержать `{`/`}`. Время visibility, backoff и TTL считается от `now()`
воркеров, поэтому часы воркеров и Redis должны быть синхронизированы (NTP).

Опции: `queue`, `prefix`, `visibilityTimeoutMs`, `maxAttempts`,
`pollIntervalMs`, `batchSize`, `drainTimeoutMs`, `failedTtlMs`, `now`,
`evalStyle`.

## Хранилище

```ts
import { createRedisStorage } from '@angarika/redis';

const storage = createRedisStorage(client);
await storage.set('session:1', { userId: 'u1' }, { ttlMs: 60_000 });
await storage.get('session:1');
await storage.keys('session:');
```

`StoragePort`: JSON-значения, TTL через `PX`, `keys`/`clear` с сортировкой по
байтам UTF-8. Дробный `ttlMs` округляется вверх до целой миллисекунды;
значение больше `Number.MAX_SAFE_INTEGER` даёт синхронный `RangeError`.
`keys`/`clear` выполняют `KEYS` + `UNLINK` в одном Lua `EVAL`:
O(N), блокируют Redis на большом keyspace; для больших наборов нужен
отдельный индекс/префиксы. Cluster не поддерживается — `EVAL` с 0 ключей
увидит только один узел, а произвольные KV-ключи нельзя свести к одному
hash-tag.

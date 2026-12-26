# @angarika/redis

Redis-адаптеры Angarika: `StoragePort`, `RateLimitPort` и очередь с DLQ. Все
операции — атомарные Lua `EVAL`; подходит node-redis v4 и ioredis.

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
if (!result.allowed) throw new HttpError(429, 'too_many_requests');
```

## Гарантии

- окно per-key — Redis hash `{ count, reset }`, TTL — `PEXPIRE`;
- `EVAL` атомарен: проверка, инкремент и TTL не видны по отдельности;
- `resetAt` — абсолютное время из `TIME` Redis, одинаковое для всех
  запросов окна; `rateLimit` middleware вычитает локальный `Date.now()`,
  поэтому часы приложения и Redis должны быть синхронизированы (NTP);
- отказ не увеличивает счётчик и не сдвигает окно;
- префикс ключей — `angarika:ratelimit:` (переопределяется `{ prefix }`).

## ioredis

`EVAL` вызывается в ioredis-форме (`eval(script, 1, key, ...args)`); для
node-redis используется форма `eval(script, { keys, arguments })`:

```ts
import Redis from 'ioredis';
import { createRedisRateLimit } from '@angarika/redis';

const limiter = createRedisRateLimit(new Redis(process.env.REDIS_URL));
```

Форма определяется автоматически: строка `status` — ioredis, booleans
`isOpen`/`isReady` — node-redis, иначе ioredis. Для обёрток и нестандартных
клиентов задайте явно:

```ts
const limiter = createRedisRateLimit(client, { evalStyle: 'node-redis' });
```

## Очередь

```ts
import { createRedisQueue } from '@angarika/redis';

const queue = createRedisQueue(client, { visibilityTimeoutMs: 30_000 });
await queue.enqueue('mail.send', { to: 'user@example.com' });

const consumer = await queue.openConsumer(async (task) => {
  await sendMail(task.payload);
});

await consumer.stop();
await queue.close();
```

`at-least-once`: claim увеличивает `attempts`, падение handler-а возвращает
задачу с backoff, после `maxAttempts` — в DLQ. `stats()`, `dlqList({ limit,
cursor })` и `dlqRequeue(id)` доступны; `dlqRequeue` клонирует запись, оригинал
остаётся в журнале. Ключи: `ready`/`reserved`/`dead` (ZSET) + hash-ы задач и
DLQ; TTL журнала чистится при claim и чтении.

Ключи одной очереди живут под общим hash-tag, поэтому адаптер работает в
Redis Cluster; `queue`/`prefix` не должны содержать `{`/`}`. Время
visibility/backoff/TTL считается от `now()` воркеров — нужна синхронизация
часов (NTP).

## Хранилище

```ts
import { createRedisStorage } from '@angarika/redis';

const storage = createRedisStorage(client);
await storage.set('session:1', { userId: 'u1' }, { ttlMs: 60_000 });
await storage.get('session:1'); // { userId: 'u1' }
await storage.keys('session:'); // ['session:1']
```

JSON-значения, TTL через `PX`, `keys`/`clear` с сортировкой по байтам UTF-8.
Дробный `ttlMs` округляется вверх до целой миллисекунды; значение больше
`Number.MAX_SAFE_INTEGER` даёт синхронный `RangeError`.
`keys`/`clear` выполняют `KEYS` + `UNLINK` в одном Lua `EVAL`: это O(N) и
блокирует Redis на большом keyspace; для больших наборов используйте
отдельный индекс/префиксы. Cluster не поддерживается: `EVAL` с 0 ключей
увидит только один узел, а произвольные KV-ключи нельзя свести к одному
hash-tag.

## Ограничения

- **fixed window**: до 2× лимита на стыке окон — свойство профиля, а не
  ошибка; sliding window — отдельное решение;
- клиент принадлежит приложению: адаптер не подключается и не закрывает
  соединение;
- поведение при недоступном Redis зависит от клиента (offline-очередь и
  ретраи ioredis); fail-open/fail-closed выбирает приложение.

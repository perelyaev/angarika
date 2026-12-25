# Redis: RateLimitPort

`@angarika/redis` — fixed-window rate limit в Redis. Пакет не зависит от
Redis-драйвера: принимает node-redis v4 (`incrBy/decrBy/pExpire/pTTL`) или
ioredis (`incrby/decrby/pexpire/pttl`).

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

## Гарантии

- `INCR`/`DECR` атомарны; `PEXPIRE` ставится только на первом запросе окна,
  отказ компенсируется `DECR`.
- `resetAt = now + PTTL` (приближён: TTL и локальные часы дают джиттер);
  отказ не сбрасывает окно.
- Если процесс упал между `INCR` и `PEXPIRE`, следующий запрос увидит
  `PTTL = -1` и поставит TTL сам — окно сдвинется на эти миллисекунды.
- Префикс — `angarika:ratelimit:`; переопределяется `{ prefix }`.
- Общий счётчик для всех процессов приложения в одном Redis.

## Ограничения

- **Fixed window** допускает до 2× лимита на стыке окон; sliding window —
  отдельное решение.
- Клиент принадлежит приложению: адаптер не подключается и не закрывает
  соединение.
- При недоступном Redis `consume` отклоняется; fail-open/fail-closed
  выбирает приложение.

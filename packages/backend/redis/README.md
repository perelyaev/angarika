# @angarika/redis

Redis-адаптер `RateLimitPort` для Angarika. Fixed-window: `INCR`/`DECR`
атомарны, `PEXPIRE`/`PTTL` — отдельные команды; отказ компенсируется `DECR`,
поэтому счётчик не растёт. Без зависимости от Redis-драйвера: подходит
node-redis v4 и ioredis.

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

- окно per-key: `INCR`/`DECR` атомарны, `PEXPIRE` ставится на первом запросе;
- TTL хранится в миллисекундах, `resetAt = now + PTTL`;
- если процесс упал между `INCR` и `PEXPIRE`, следующий запрос увидит
  `PTTL = -1` и поставит TTL сам (окно начнётся на миллисекунды позже);
- отказ не сбрасывает окно, не увеличивает счётчик и не уменьшает `resetAt`
  (`resetAt` приближён: TTL и локальные часы дают джиттер в миллисекундах);
- префикс ключей — `angarika:ratelimit:` (переопределяется `{ prefix }`).

## ioredis

Методы ioredis называются `incrby/pexpire/pttl`; адаптер принимает оба
варианта:

```ts
import Redis from 'ioredis';
import { createRedisRateLimit } from '@angarika/redis';

const limiter = createRedisRateLimit(new Redis(process.env.REDIS_URL));
```

## Ограничения

- **fixed window**: до 2× лимита на стыке окон — свойство профиля, а не
  ошибка; sliding window — отдельное решение;
- клиент принадлежит приложению: адаптер не подключается и не закрывает
  соединение;
- Redis недоступен → `consume` отклоняется; fallback (fail-open/fail-closed)
  выбирает приложение.

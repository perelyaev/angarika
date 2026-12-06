# @angarika/backend-rate-limit

`RateLimitPort` and an in-memory fixed-window adapter for Angarika.

```ts
import { createMemoryRateLimit, rateLimit } from '@angarika/backend-rate-limit';

const limiter = createMemoryRateLimit();

app.use(rateLimit(limiter, { limit: 60, windowMs: 60_000 }));
```

Denied requests throw `HttpError(429, code: "too_many_requests")` with
`retryAfterSeconds`; the middleware does not silently drop.

This is a **fixed window**: at the boundary between two windows a client can
receive up to 2× the configured limit. That is a documented property of the
default, not a bug. A sliding-window adapter is a separate, profiled decision.

The in-memory adapter increments synchronously. The async port contract
requires any remote adapter to be **atomic per key** (Redis `INCR` + `EXPIRE`
or a Lua script), not read-modify-write.

`maxKeys` (default 100 000) bounds the key map: on overflow expired buckets are
swept first, then the oldest key is evicted. This is a memory ceiling, not a
correctness guarantee under an adversary with unlimited unique IPs.

The key defaults to `ctx.ip`. Behind a proxy, configure `trustedProxies` on
the Node adapter first; otherwise the socket IP is used.

Docs: https://angarika.ru · MIT © Angarika contributors

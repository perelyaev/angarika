# @angarika/backend-rate-limit

`RateLimitPort` and an in-memory fixed-window adapter for Angarika.

```ts
import { createMemoryRateLimit, rateLimit } from '@angarika/backend-rate-limit';

const limiter = createMemoryRateLimit();

app.use(rateLimit(limiter, { limit: 60, windowMs: 60_000 }));
```

Denied requests throw `HttpError(429, code: "too_many_requests")` with
`retryAfterSeconds`; the middleware does not silently drop.

The key defaults to `ctx.ip`. Behind a proxy, configure `trustedProxies` on
the Node adapter first; otherwise the socket IP is used.

Docs: https://angarika.ru · MIT © Angarika contributors

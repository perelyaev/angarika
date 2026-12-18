# @angarika/pwa

Уровень А: webmanifest и service worker для контентных страниц без hydration.

```ts
const manifest = buildManifest({
  name: 'Angarika',
  icons: [
    { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
    { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
  ],
});

const sw = buildServiceWorker({
  version: '1',
  routes: [{ prefix: '/docs', mode: 'force-cache' }],
  networkOnly: ['/api', '/auth', '/payments/webhook'],
});
```

- `force-cache` → stale-while-revalidate;
- `no-store` → network-only, офлайн → offline-страница;
- `/api`, auth и мутации — network-only; офлайн-очередь — отдельный opt-in.
  `force-cache` — только для публичных страниц: `Set-Cookie` в браузере не
  виден, персонализированный ответ должен сам отдавать `no-store`/`private`.

SW и манифест — шаблоны сборки, не импорт в ядро. Офлайн-очередь мутаций —
уровень Б (`src/offline/`): `openOfflineQueue`, IndexedDB, `replay()`,
`retry(id, { headers })`, дедуп по `(method, url, idempotencyKey)`,
`Idempotency-Key` при отправке, `scope`/`clear`/`discard`/`list`,
`authHeaders`, барьер `seq` и таймауты. См. `docs/pwa.md`.

## Публичный API

Поддерживается только root-export `@angarika/pwa`; `exports` блокирует
deep-import из `dist`. `computeBackoff`, `classifyResponse`, `filterHeaders`,
`parseRetryAfter` и `generateRequestId` — внутренние helper'ы, помеченные
`@deprecated`: в 1.x они остаются для совместимости, в 2.0.0 будут удалены.
Границы контракта и semver-политика:
[`docs/design/pwa-semver-audit.md`](../../../docs/design/pwa-semver-audit.md).

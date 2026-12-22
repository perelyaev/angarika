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
  networkOnly: ['/api', '/auth', '/api/webhooks'],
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

## CLI-рецепт

Node-only подпуть `@angarika/pwa/cli` — владелец рецепта `angarika add pwa`:
шаблоны `src/pwa.ts`, `scripts/pwa-check.ts`, offline-страницы, иконок,
диапазоны версий и описание точки подключения для патчера приложения.
Корневой импорт `@angarika/pwa` остаётся браузерным и не загружает `node:*`.

```ts
import { PWA_APP_REGISTRATION, pwaFiles } from '@angarika/pwa/cli';
```

## Публичный API

Поддерживаются root-export `@angarika/pwa` и CLI-подпуть `@angarika/pwa/cli`;
`exports` блокирует произвольный deep-import из `dist`. `computeBackoff`,
`classifyResponse`, `filterHeaders`,
`parseRetryAfter` и `generateRequestId` — внутренние helper'ы, помеченные
`@deprecated`: в 2.x они остаются для совместимости, удаление запланировано
на 3.0.
Сырые строковые шаблоны `PWA_MODULE_TEMPLATE`, `PWA_CHECK_TEMPLATE` и
`PWA_OFFLINE_HTML` в `@angarika/pwa/cli` тоже помечены `@deprecated` и будут
скрыты из public exports в 3.0; для рецепта используйте `pwaFiles()`.
Границы контракта и semver-политика:
[`docs/design/pwa-semver-audit.md`](../../../docs/design/pwa-semver-audit.md).

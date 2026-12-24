# PWA

`@angarika/pwa` — webmanifest, service worker (уровень А) и opt-in
офлайн-очередь мутаций (уровень Б). Сайт без SW остаётся обычным сайтом;
без `openOfflineQueue` поведение — только уровень А.

## Публичный контракт и semver

Поддерживаемый вход — только root-export `@angarika/pwa` (`package.json`
`exports` блокирует deep-import из `dist`). Стабильные runtime-экспорты:
`buildManifest`, `buildServiceWorker`, `DEFAULT_NETWORK_ONLY`,
`createOfflineQueue`, `openOfflineQueue`, `createMemoryOfflineStore`,
`openIndexedDbOfflineStore`, а также константы
`DEFAULT_BLOCKED_HEADERS`/`REQUEST_ID_PATTERN` и public-типы.

`computeBackoff`, `classifyResponse`, `filterHeaders`, `parseRetryAfter` и
`generateRequestId` — внутренние helper'ы очереди; в 3.0 удалены из
root-экспортов. Используйте `openOfflineQueue`/`createOfflineQueue` и
`requestIdFactory`; см. [design/pwa-semver-audit.md](design/pwa-semver-audit.md).
Golden-тест `src/public-api.test.ts` фиксирует runtime-экспорты и
`exports`-карту, чтобы изменение контракта было видно в diff.

```ts
buildManifest({
  name,
  icons: [
    { src: '/icon-192.png', sizes: '192x192' },
    { src: '/icon-512.png', sizes: '512x512' },
  ],
});
buildServiceWorker({
  version: '1',
  routes: [{ prefix: '/docs', mode: 'force-cache' }],
});
```

Маппинг:

- `force-cache` → stale-while-revalidate;
- `no-store` → network-only; офлайн → `/offline`;
- `network-first` → свежий сетевой ответ, кэш для офлайна; ошибка сети →
  последний успешный ответ или `/offline`;
- `/api`, auth, вебхуки, мутации → network-only.
  `networkOnly` в конфиге **объединяется** с дефолтами `/api` и `/auth`,
  а не заменяет их.

Кэшируется готовый HTML по URL, не данные для hydration.
`force-cache` допустим только для публичных/неперсонализированных страниц:
`Set-Cookie` не виден браузерному `Headers`, поэтому персонализированный ответ
обязан сам отдавать `Cache-Control: no-store|private`; SW не кладёт такие
ответы в кэш.

Редактируемые страницы (лендинг) используют `network-first`: после публикации
обычный посетитель получает новую версию с первого запроса, а без сети видит
последний успешный снимок (или `/offline`, если его ещё не было).

`SHELL` должен ссылаться на реально существующие ответы: `install` падает
целиком, если хотя бы один URL отдаёт 404. Офлайн-страница прекашируется
автоматически вместе с shell.

## Уровень Б: офлайн-очередь мутаций

Это не `QueuePort`: отдельный узкий контракт `OfflineQueue` в IndexedDB.
Только `POST`/`PUT`/`PATCH`/`DELETE`; файлы, стримы, вебхуки вне скоупа.

```ts
const queue = await openOfflineQueue({ baseDelayMs: 1_000, maxAttempts: 5 });
// null — IndexedDB недоступна: очередь отсутствует, поведение уровня А

await queue.enqueue({
  method: 'POST',
  url: '/api/bookings',
  headers: { 'content-type': 'application/json' }, // Authorization не сохраняется
  body: '{"room":1}',
  idempotencyKey: 'booking-1',
});
const result = await queue.replay();
// { processed, sent, failed, skipped }
```

- `requestId` генерируется при enqueue по той же маске
  `[A-Za-z0-9._-]{8,128}`, что и сервер (1.13.1), сохраняется в записи и
  ставится заголовком `x-request-id` при отправке.
- Порядок — монотонный `seq` (транзакция `seq + insert` в IndexedDB), а не
  `enqueuedAt`; `enqueuedAt` — только для UI.
- Заголовки `authorization`, `cookie`, `proxy-authorization`, `set-cookie` не
  сохраняются; запись получает `needsAuth: true` и replay её пропускает.
  Заголовки нестандартных схем (`x-api-key` и т.п.) нужно добавить явно в
  `blockedHeaders`.
- `retry(id, { headers })` использует свежие заголовки для одной отправки и не
  сохраняет их; после перелогина UI передаёт сюда токен. (Deny-list — политика
  хранения; переданные на retry заголовки в IndexedDB не попадают.)
  `retry` берёт тот же Web Lock с ожиданием, поэтому не обгоняет активный
  `replay()` и не ломает порядок `seq`.
- `idempotencyKey` уходит заголовком `Idempotency-Key` (имя задаётся
  `idempotencyHeader`, по умолчанию `idempotency-key`). Если ключ не передан,
  им становится `requestId` (дефолт 1.18). Клиентский дедуп — по
  `(scope, method, url, idempotencyKey)`: **дедуп двойного клика работает
  только с явным `idempotencyKey`**; авто-ключ уникален для каждого enqueue.
  Повторный `enqueue` с тем же ключом и тем же телом возвращает существующую
  запись (включая `sent`/`failed`); другое тело — `TypeError`. После `sent`
  тело очищается, но хэш тела сохраняется для дедупа. Для `failed` новая
  попытка — `retry(id)` или новый ключ.
- Ответы: `2xx` → `sent`; network/5xx/408/429 → backoff и повтор до
  `maxAttempts`; прочие `4xx` → `failed` сразу, с `reason`, `statusCode` и
  фрагментом тела; `401/403` → `unauthorized`, `409` → `conflict`.
  `Retry-After` понимает секунды и HTTP-дату. Backoff ограничен
  `capDelayMs` (по умолчанию 30 с) и имеет джиттер; явный `Retry-After`
  сервера этим cap-ом не срезается.
- `replay()` не ждёт backoff-задержек: запись с будущим `nextAttemptAt`
  пропускается (`skipped`), управление возвращается сразу.
- `replay()` живёт в окне: берёт Web Lock `angarika-offline-replay`; при
  `ifAvailable: false` (лок занят) планирует повторную попытку через
  `lockRetryMs` (2 с), подписка на `online` остаётся за приложением. В
  service worker `navigator.locks` нет, поэтому replay туда не переносится.
  Закрытие последней вкладки завершает replay вместе с локом.
- Fallback без Web Locks — claim-запись в IndexedDB: TTL 30 с, heartbeat 5 с;
  без Web Locks гарантия «один replay» слабее и зависит от TTL.
- `needsAuth` не ретраится автоматически; `retry(id)` сбрасывает `attempts`.
- `authHeaders()` вызывается в момент отправки и даёт свежие заголовки без
  сохранения в IndexedDB; `needsAuth`-записи отправляются, когда он задан.
- `fetch` идёт с `credentials: 'same-origin'`; при ошибке store в `replay`
  вызывается `onError`, наружу исключение не выбрасывается, возвращается
  частичный результат. `now` переснимается на каждой записи цикла.
- `fetch` идёт с `redirect: 'manual'`: `3xx`/`opaqueredirect` → `failed`
  с причиной `redirect` (`opaqueredirect` — `unauthorized`), а не `sent` по
  HTML-странице логина.
- Заголовки `x-request-id` и `Idempotency-Key` (имя из `idempotencyHeader`)
  зарезервированы: на enqueue они вырезаются и не сохраняются, очередь ставит
  их сама; это исключает склейку вида `id-1, <uuid>`.
- `replay()` по умолчанию останавливается на первой непройденной записи
  (барьер по `seq`); `replay({ continueOnFailures: true })` или опция
  `continueOnFailures` продолжают независимые записи.
- `scope` на записи и очереди: `get`, `list`, `retry`, `clear(scope)`,
  `discard`.
  `get/discard/retry/clear` ограничены текущим scope (`clear` с другим scope
  → `RangeError`); записи другого scope не видны и не отправляются. При
  выходе пользователя создайте очередь с его scope и вызовите `clear()`.
  В scoped-очереди `enqueue({scope: другой})` → `RangeError`; TTL-очистка
  тоже ограничена текущим scope.
- `requestTimeoutMs` (30 с) обрывает зависший fetch как network-ошибку;
  `lockWaitMs` (10 с) ограничивает ожидание лока в `retry`.
- После `sent` тело очищается; терминальные записи старше `retentionMs`
  (7 дней, включая `failed`) удаляются. IndexedDB имеет индексы `status`/`seq`; при
  `openOfflineQueue` вызывается `navigator.storage.persist()` (best-effort).
  Шкаф может быть вытеснен браузером (Safari — после 7 дней вне Home Screen).
- Ошибка открытия IndexedDB возвращает `null`; `onblocked` не подвешивает
  приложение, `onversionchange` закрывает старую вкладку.
- IndexedDB `DB_VERSION = 4`: при обновлении с v3 один раз пересчитываются
  `scope`/`dedupeKey`/`bodyHash`; legacy `sent` без `bodyHash` (тело уже
  потеряно) удаляется. Удаление освобождает `dedupeKey`: повторный enqueue
  той же мутации после апгрейда создаст новую pending-запись и отправит её
  повторно — рассчитывайте на серверный `Idempotency-Key`. Lazy-поиск по
  старому `dedupeKey` после 1.19 удалён, runtime `add` работает только с
  новым ключом.

## Живой потребитель уровня А

`docs-site` из приватного репозитория `perelyaev/angarika.ru` генерирует
`/manifest.webmanifest` и `/sw.js` через `buildManifest`/`buildServiceWorker`.
Публичные HTML (`/`, `/docs/*`,
`/offline`) отдаются с `public, max-age=0, must-revalidate`; precache включает
`/`, `/docs`, `/offline`, `/style.css?v=<ASSET_VERSION>`, `/favicon.svg` и
PNG-иконки 192/512. `/docs/search`, `/healthz`, `/sw.js` и manifest —
network-only. `/offline` исключена из поискового индекса, версия SW следует
`manifest.hash` сборки страниц.

## CLI-рецепт `angarika add pwa`

Для существующего TypeScript-проекта Angarika команда создаёт уровень А:
`src/pwa.ts` (`registerPwa`/`createPwaApp`, `/pwa-register.js`), `pwa/offline.html`,
PNG-иконки 192/512, `scripts/pwa-check.ts`; добавляет `@angarika/pwa`,
`tsx` при необходимости и скрипт `pwa:check`; подключает `registerPwa(app)`
перед `serve(app)` в типовом стартере. Файлы сравниваются побайтно,
повторный запуск идемпотентен, чужое без `--force` не перезаписывается;
`--dry-run` при конфликте показывает `conflict` и не падает.
Конфликт PWA-маршрутов ищется не только в `app.ts`, но и в его локальных
импортах; нерезолвленные модули печатаются как `note`.
После `npm install && npm run pwa:check` проверяются MIME и cache headers
manifest/sw, `Service-Worker-Allowed`, PNG-иконки, `/offline`, precache и
network-only `/api`/`/auth`, `/pwa-register.js`, идемпотентность
`registerPwa` и подключение в `src/app.ts`. Опции `registerPwa(app, { routes })`
разбираются **статически** через TypeScript AST, без исполнения `app.ts`:
`force-cache` на нестандартных HTML-префиксах даёт `FAIL custom options` и
подсказку. Если `typescript` в проекте недоступен, проверка опций
пропускается с NOTE. В HTML-layout
добавьте `<link rel="manifest" href="/manifest.webmanifest">` и
`<script src="/pwa-register.js" defer></script>`; произвольную разметку CLI не
переписывает. Браузерный E2E остаётся отдельной приёмкой.

Дефолты рецепта безопасные: `force-cache` только для собственных
`/offline`, `/icons`, `/pwa-register.js`; `/` и `/docs` — `no-store`
(офлайн-фолбэк работает, но пользовательский HTML не кэшируется). Публичные
страницы включаются явно через `options.routes` с `mode: 'force-cache'`;
кэшировать персонализированные ответы нельзя. `startUrl` по умолчанию `/`.

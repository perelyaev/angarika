# Changelog

## [3.35.0] - 2026-12-30

### feat

- **render**: opt-in Streaming SSR (`streaming: true`) на React 19:
  layout-shell отдаётся сразу, страница — после `data()`; fallback из
  ближайшего `loading.tsx`; ответ всегда `no-store`

### docs

- streaming и `loading.tsx` в page-render, README и docs-site

## [3.34.0] - 2026-12-30

### feat

- **admin**: TOTP-секреты шифруются at rest через `createAdmin({ totpSecretKey })`
  (AES-256-GCM, `enc:v1`); старые открытые секреты мигрируют лениво, потеря
  ключа не блокирует вход по резервным кодам

### docs

- ключ TOTP, миграция и деградация в `docs/admin.md`

## [3.33.0] - 2026-12-30

### feat

- **render**: file-based `sitemap.ts`/`robots.ts` — `mountAppRouter`
  отдаёт `/sitemap.xml` и `/robots.txt`; типы `Sitemap`/`Robots`,
  валидация и XML-escaping

### docs

- sitemap/robots в page-render, README и docs-site

## [3.32.0] - 2026-12-30

### feat

- **render**: file-based `middleware.ts` в корне `src/app` — `mountAppRouter`
  монтирует `default(ctx, next)` до API-маршрутов и страниц; отключается
  опцией `middleware: false`

### docs

- middleware в page-render, README и docs-site

## [3.31.0] - 2026-12-30

### feat

- **render**: `revalidatePath`/`revalidateTag` и `tags` у страниц:
  точечная инвалидация ISR в памяти и на диске; `revalidatePath(path,
'layout')` сбрасывает поддерево

### fix

- **admin**: timing-тест несуществующего логина получил таймаут 20 с

### docs

- инвалидация ISR, теги и дисковые файлы

## [3.30.0] - 2026-12-29

### feat

- **render**: `notFound()` и `redirect(location, 303|307|308)` для
  control-flow из `data()`/рендера: 404 через root `not-found.tsx` и
  3xx с `Location`; проверки устойчивы к копиям пакета, location валидируется

### docs

- notFound/redirect в page-render, README и docs-site

## [3.29.0] - 2026-12-29

### feat

- **render**: `metadata`/`generateMetadata` для страниц: `title`,
  `description`, `robots`; результат приходит в `PageLayoutProps.metadata`,
  а без root layout используется в `<title>`/`<meta name="description">`;
  `generateMetadata` ограничен `dataTimeoutMs` и работает в SSR и SSG

### docs

- metadata в page-render, README и docs-site

## [3.28.0] - 2026-12-29

### feat

- **render**: корневой `not-found.tsx` — 404-страница по умолчанию для
  путей вне IR: `{ pathname }`, root layout, `404`/`no-store`; опция
  `notFound` имеет приоритет

### docs

- `not-found.tsx` в page-render, README и docs-site

## [3.27.0] - 2026-12-29

### feat

- **render**: дисковый ISR через `revalidateDir` — HTML пишется атомарно
  (`tmp` → `rename`), гидратируется при создании handler и переживает
  рестарт; ошибки диска best-effort, лимит `revalidateMaxEntries`
  синхронизирует память и файлы

### docs

- дисковый ISR и требования к каталогу

## [3.26.0] - 2026-12-29

### feat

- **render**: `error.tsx` — ближайший к странице error boundary: получает
  `{ error, reset }`, рендерится в layout-цепочке с `500`/`no-store`;
  ошибки boundary не ломают fallback на текстовый 500
- ISR: single-flight для холодного рендера и backoff после неудачного
  фонового обновления (`revalidateRetryAfterMs`)

### docs

- `error.tsx`, ограничения `loading.tsx` (streaming нет), ISR single-flight
  и backoff

## [3.25.0] - 2026-12-29

### feat

- **render**: ISR через `export const revalidate = N` — page-handler кэширует
  HTML в памяти, отдаёт свежий ответ, после истечения — stale и фоновое
  обновление (`stale-while-revalidate`); запросы с `Cookie`/`Authorization`
  обходят кэш; `revalidateMaxEntries` ограничивает память (по умолчанию 500)

### docs

- ISR в `page-render.md`, README render и docs-site; ограничения — только
  in-memory, без дискового/распределённого кэша

## [3.24.0] - 2026-12-29

### feat

- **render**: `generateStaticParams` для SSG — динамические `:id` и `*`
  раскрываются в конкретные страницы, `params` передаются в `data()`;
  пустой список и отсутствие генератора дают `onSkip` (`dynamic`/`empty`)
  или `PageBuildError` при `strict`; небезопасные значения и wildcard
  отклоняются

### fix

- **admin**: flaky scrypt-тест перебора получил таймаут 20 с

### docs

- SSG: `generateStaticParams`, ограничения и пример; README render

## [3.23.0] - 2026-12-28

### feat

- **queue**: `maxPayloadBytes` у MemoryQueue, SQLite, Postgres и Redis —
  `enqueue` отклоняет JSON-payload больше лимита `RangeError`-ом, не
  записывая задачу; по умолчанию лимита нет

### docs

- `docs/queue.md`: лимит payload и когда его задавать

## [3.22.0] - 2026-12-28

### feat

- **render**: `mountAppRouter` — runtime-интеграция `src/app`:
  регистрирует `route.ts` из собранного `buildDir` как HTTP-методы
  `(request, ctx) => Response|unknown` и монтирует страницы одним catch-all
  после API-роутов; `[[...slug]]` регистрируется и на родительский путь
- `mountAppRouter` принимает `loadModule` для тестов/кастомного загрузчика
  и `pageOptions` для `notFound`/renderer/кэша

### docs

- `page-render.md` и README `@angarika/render`: пример runtime-интеграции
  `src/app`; `pages:build` собирает `route.ts` в `.angarika/pages`

## [3.21.0] - 2026-12-28

### feat

- **cli**: `pages:build` автоматически собирает `src/app` через
  `@angarika/approuter`, если legacy `app/` отсутствует; `--root src/app`
  работает явно, приоритет `app/` сохраняется
- **html**: `safeUrl(value, { protocols? })` — allowlist http/https/mailto и
  относительных путей, запрет `javascript:`/`data:` и управляющих символов

### fix

- **admin**: scrypt-операции ограничены двумя конкурентными слотами (128 MiB
  на попытку), чтобы распределённый флуд логинов не амплифицировал память
- **sqlite**: `isApplied` внутри транзакции + тест; runner пропускает
  миграцию, применённую другим процессом
- **docs**: статус legacy `app/` vs целевого `src/app`, XFF all-trusted,
  `pages:build` для `src/app`; full-source берёт dossier из git

## [3.20.0] - 2026-12-28

### fix

- **postgres**: перевод просроченных задач в DLQ и nack теперь атомарны
  (`WITH ... DELETE ... RETURNING ... INSERT`), ложные dead letters при
  гонке с ack устранены; миграции сериализуются `pg_advisory_xact_lock`
- **admin**: неизвестный/отключённый логин проверяет фиктивный scrypt-хеш —
  время ответа больше не выдаёт существование пользователя; scrypt поднят до
  OWASP N=2^17 с перехешированием при входе; лимитер ограничен по размеру и
  агрегирует IPv6 до /64
- **core**: NUL в параметрах пути (`%00`) — 400; стек 4xx больше не пишется
  в лог; shutdown-сигнал доступен как `ctx.signal` и закрывает SSE/стримы
- **render**: `renderStaticPages` сообщает о пропущенных динамических
  маршрутах через `onSkip`/`strict` и устойчиво срезает префикс
  `src/app`
- **approuter**: `catchAll` различает `[...slug]` и `[[...slug]]`;
  `:`/`*` в статических сегментах — ошибка конвенции
- **cli**: сортировка route-таблиц не зависит от locale

### chore

- **release**: publish-job получает dist из verify-артефакта и не запускает
  install-скрипты в OIDC-окружении; pnpm зафиксирован, NPM_TOKEN остаётся
  только в token-fallback, Rekor/registry 409 повторяются идемпотентно; CI
  использует `pipefail`
- **full-source**: bundle включает фикстуры/шаблоны и режется на части для
  передачи внешнему ревьюеру
- bench: await taskset/taskkill, таймауты waitReady, per-connection окно WS,
  честный Request на итерацию; документация синхронизирована (27 пакетов)

## [3.19.0] - 2026-12-27

### feat

- **cli**: `route:list` читает `src/app` через `@angarika/approuter`
  (KIND/METHOD/PATH/FILE, `--verbose` — operation/layouts, `--json` с
  `kind`/`layouts`/`operationId`); приоритет `app/` → `src/app` → IR
- пустой/посторонний `src/app` не скрывает IR-проект; ошибки сканеров
  отдаются как `CliError` и JSON `{error,code}`

## [3.18.0] - 2026-12-27

### feat

- **html**: новый пакет `@angarika/html` (R5) — `html`-тег с
  экранированием интерполяций, `raw()` для доверенной разметки,
  `escapeHtml`/`renderHtml`; ноль зависимостей и DOM-типов
- массивы склеиваются, null/undefined/false пусты, числа/bigint/true
  экранируются; объекты/функции/Symbol и циклические массивы — `TypeError`
- защита: `raw` требует строку, бренд глобальный (Symbol.for), README
  фиксирует ограничения контекста и URL-схем

## [3.17.0] - 2026-12-27

### feat

- **islands**: новый пакет `@angarika/islands` (R4) — серверная разметка
  `data-island` с экранированием и клиентский загрузчик по реестру;
  `mountIslands` возвращает `{ mounted, errors }`, DOM-типы не нужны
- строгая сериализация props (массивы, Symbol, NaN/Infinity и функции —
  `TypeError`), реестр без цепочки прототипов, без повторного монтирования

## [3.16.0] - 2026-12-27

### feat

- **render**: статическая генерация (R3) — `renderStaticPages` рендерит
  страницы из IR `@angarika/approuter` в HTML, `writeStaticPages` пишет
  `/about` → `about/index.html`; динамические маршруты пропускаются до
  `generateStaticParams`
- защита: запись только внутри `outDir`, `data()` прерывается по
  `dataTimeoutMs`, `origin` и `renderer` валидируются

## [3.15.0] - 2026-12-27

### feat

- **render**: порт `PageRenderer` и `createReactRenderer` (R2);
  `createPageHandler` принимает `renderer`, функциональный `render`
  сохранён для совместимости; оба одновременно — `TypeError`

### docs

- `page-render` и ADR routing: R2 отмечен, порт и пример обновлены

## [3.14.0] - 2026-12-27

### feat

- **approuter**: новый пакет `@angarika/approuter` — сканер `src/app`:
  `page`/`layout`/`route`, layout-цепочка, динамические и catch-all
  сегменты, route-группы, канонический `operationId`
- диагностика конвенции: default export, HTTP-методы, page/route и дубли,
  динамические имена, catch-all, `mode`, duplicate layout, отсутствующий root

### docs

- ADR routing: R1 отмечен реализованным, маппинг `AppRoute → RouteInfo`;
  API reference, naming ADR и README обновлены; пакетов 25

## [3.13.0] - 2026-12-27

### feat

- **cli**: `route:list --json` единый для IR и `app/` — канонический
  `path` плюс совместимый `route`; поля веток документированы и покрыты
  тестами (override, WS, guards, operationId)

### docs

- design route model: канонический `RouteInfo`, файловая конвенция `app/`
  как build-time проекция, инварианты operationId/конфликтов, границы
  сканера; синхронизированы `adr-routing`, `cli.md` и roadmap

## [3.12.0] - 2026-12-26

### feat

- **core**: `TracerPort`/`SpanPort` — опциональная трассировка запросов
  (`http.request`, статус/длительность/ошибка); `AppOptions.tracer`
- **build**: `check:node-sqlite` в `verify` — импорт `node:sqlite` без
  `ExperimentalWarning` и пин `engines.node >=24`

## [3.11.0] - 2026-12-26

### feat

- **node**: `serve()` по умолчанию включает `stdoutLogger()`, если приложение не создано с явным logger; `logger:false` ставит `nullLogger`, явный logger приоритетнее; `App.setLogger`/`loggerConfigured`; `StdoutLoggerOptions`/`JsonLoggerOptions`

## [3.10.0] - 2026-12-26

### feat

- **node**: trustedProxies принимает IPv4/IPv6 CIDR; IPv4-mapped IPv6
  нормализуется (dotted/hex/expanded), IPv4 и IPv6 матчатся раздельно,
  неверный префикс — ошибка старта

## [3.9.0] - 2026-12-26

### feat

- **redis**: `StoragePort` — `createRedisStorage`: JSON-значения, TTL через
  `PX`, `keys`/`clear` с сортировкой по байтам UTF-8 и экранированием glob;
  контракт `describeStorageContract` на `ioredis-mock`

## [3.8.0] - 2026-12-26

### feat

- **redis**: `AtLeastOnceQueuePort` + `DeadLetterQueuePort` —
  `createRedisQueue` на атомарных Lua `EVAL`: ZSET ready/reserved/dead,
  visibility timeout, attempts/backoff, DLQ (`stats`, `dlqList` с cursor,
  `dlqRequeue`), TTL журнала; контракты очереди на `ioredis-mock`

## [3.7.0] - 2026-12-25

### feat

- **redis**: новый пакет `@angarika/redis` — `RateLimitPort` с fixed-window
  одной атомарной Lua-операцией (проверка, инкремент, `PEXPIRE`), совместим с
  node-redis и ioredis, контракт `describeRateLimitContract` на
  `ioredis-mock`

## [3.6.0] - 2026-12-25

### feat

- **postgres**: `AtLeastOnceQueuePort` + `DeadLetterQueuePort` —
  `createPostgresQueue` на `FOR UPDATE SKIP LOCKED`, visibility timeout,
  attempts/backoff, DLQ (`stats`, `dlqList`, `dlqRequeue`); контракты очереди
  прогоняются на PGlite

## [3.5.0] - 2026-12-25

### feat

- **postgres**: `MigrationStore` — журнал `_angarika_migrations`, транзакция
  на отдельном соединении `pg.Pool`/PGlite, откат DDL и записей вместе;
  контракт `describeMigrationStoreContract` на PGlite

### chore

- **release**: детерминированный pre-release gate (`review:release`) и пакет
  для независимого AI-ревью (`review:ai`); gate встроен в `--prepare` и
  Publish workflow
- **cli**: удаление временных каталогов тестов на Windows ретраится, а
  неудалённые каталоги не теряются

## [3.4.0] - 2026-12-25

### feat

- **postgres**: новый пакет `@angarika/postgres` — `StoragePort` поверх
  PostgreSQL (`pg.Pool`, PGlite или любой структурный `query`), JSON round-trip,
  TTL, `sweep`, `COLLATE "C"` для порядка ключей; контракт проверяется на PGlite

## [3.3.0] - 2026-12-24

### feat

- **react/ui/render/blocks/console**: поддержка React 19 — dev/test переведены на
  React 19.3.1 и `@types/react(-dom)` 19; peer-диапазон остаётся `>=18.2 <20`,
  потребители на React 18 продолжают работать
- **react**: `useLatestRef` возвращает `RefObject` вместо устаревшего
  `MutableRefObject` (в React 19 `current` изменяем)

### build

- tsx 4.23.16
- typescript-eslint 8.76.0 (четыре лишних assertion удалены)
- @types/node 26.6.12

## [3.2.0] - 2026-12-24

### feat

- **console**: whole-page preview across content and blocks (3e9d8ba)
- **admin**: password minimum 10 by default (e6faca7)
- **console**: derive Admin API base from bundle URL (537e974)
- **admin**: viewer read-only panels, command wiring check and session audit (3d2f9d8)
- **admin**: two-factor auth, media library, media picker and multi-user roles (e8f17a3)

### fix

- harden redirect schemes, aria-invalid and CI supply chain (2d9b18e)
- **admin**: address review findings in auth, migrations and roles (17f1ef1)

## [3.1.0] - 2026-12-24

### feat

- **node**: `publicOrigin` option for absolute links and redirects; Host stays untrusted
- **settings**: новый пакет `@angarika/settings` — типизированные runtime-настройки на Standard Schema, CAS-версии, SQLite и memory адаптеры
- **admin**: новый пакет `@angarika/admin` — браузерный контракт и серверная Admin API-фича: вход владельца, сессии, CSRF/Origin, capability-команды, манифест, аудит и интеграция настроек
- **console**: новый пакет `@angarika/console` — статический React SPA локальной консоли: вход, навигация по манифесту, настройки и «О системе»
- **admin**: `defineAdminResource`, `registerAuditAdmin`, `POST /api/resources/:id/list` и встроенный read-only журнал аудита с capability, фильтрами и cursor-пагинацией
- **console**: универсальная resource-панель с таблицей, badge-колонками, фильтрами и серверной пагинацией
- **admin/console**: контракт content-панели и UI для типизированного контента: черновик, предпросмотр, публикация, история ревизий и откат
- **blocks**: новый пакет `@angarika/blocks` — `PageDocument`, реестр блоков, Standard Schema props, валидатор с лимитами и React-адаптер `./react`; лендинг собирается из блоков
- **console**: панель `blocks` — простой редактор секций без drag-and-drop: каталог, поля, добавление, порядок, удаление, черновик, предпросмотр, публикация и откат
- **blocks**: острова — `defineIsland` в `./react` (SSR + JSON-props) и `./client` с гидратацией без React: `hydrateIslands`, `createIslandRuntime`, изоляция ошибок и очистка
- **admin**: пароль владельца хранится в SQLite и меняется из консоли (`registerSecurityAdmin`): список сессий, отзыв одной сессии, выход на всех устройствах; схема БД версионируется и мигрирует аддитивно
- **admin**: пределы хранения аудита (`auditRetention`, `pruneAudit`) и выгрузка (`audit.export`); `audit.prune` помечен `danger`
- **console**: панель «Безопасность», подтверждение `danger`-команд из манифеста, экспорт и очистка ресурсов
- **console**: сравнение ревизий контента и секций с опубликованной версией (полевой и секционный diff)
- **admin/console**: отложенная публикация контента (`publishAt`) с ленивым включением на публичном сайте и командой отмены `cancelSchedule`
- **admin**: двухфакторный вход (TOTP RFC 6238) с резервными кодами, челленджем `POST /api/session/mfa` и миграцией схемы v3
- **console**: подключение/выключение 2FA в панели «Безопасность» и второй шаг входа экраном кода
- **admin/console**: панель медиатеки `kind: 'media'` — загрузка base64, проверка сигнатуры, список с URL и удаление; блок `ui.image` для лендинга
- **console**: поля блоков с `kind: 'media'` выбираются из медиатеки (`mediaCommand`), с превью и сохранением валидации схемы
- **admin/console**: несколько пользователей с ролями owner/editor/viewer, вход по логину, панель управления пользователями, миграция схемы v4 и защита последнего владельца
- **admin/console**: исправления по ревью — защита от replay TOTP (v5), атомарные миграции, capabilities только для владельца, fail-closed мутирующие команды, лимит входа по паре «IP + логин», очистка MFA-челленджей при смене пароля, роль по умолчанию `editor` в панели пользователей
- **admin/console**: read-only режим панелей для роли без записи, проверка ссылок «панель → команда» (`assertCommandWiring`), аудит входа/выхода/2FA и выгрузки журнала, запрет удаления используемого медиа
- **admin/console**: цельный предпросмотр страницы (`pagePreviewCommand`) — одна ссылка показывает черновики текстов и секций; публичный рендерер принимает `?token=…&blocks=…`
- **ui**: Dialog, DropdownMenu, Toast и Form без внешних зависимостей — фокус, клавиатура, aria-связи, пауза таймера
- **docs**: английские quick-start и сгенерированный English API reference; генератор ведёт ru+en
- **ci**: публикация из GitHub Actions с provenance, проверкой тега/версий и CycloneDX SBOM; `release.mjs --prepare`
- **test**: mutation testing Stryker для auth и core

### fix

- **core**: `ctx.redirect` не уводит относительный ввод на чужой origin
- **release**: golden и API-reference обновляются после bump `VERSION`; таймаут registry — 10 минут

## [3.0.1] - 2026-12-23

### fix

- **core**: decode named path params once; malformed encoding returns 400; wildcard stays raw
- **node**: strict Host validation (400), one canonical request target for fast/rich, validate X-Forwarded-For and strip ports
- **core**: WebSocket `allowedOrigins` rejects foreign/missing Origin with 403 before upgrade
- **auth**: verify `nbf`, reject tokens with unsupported `crit`
- **sqlite**: `keys`/`clear` with a prefix no longer miss astral-plane keys

## [3.0.0] - 2026-12-23

### breaking

- удалены `jwtAuth`, `listen`, `upgradeWebSockets`
- из `@angarika/pwa` удалены `computeBackoff`, `classifyResponse`, `filterHeaders`, `parseRetryAfter`, `generateRequestId`
- из `@angarika/pwa/cli` удалены сырые шаблоны `PWA_MODULE_TEMPLATE`, `PWA_CHECK_TEMPLATE`, `PWA_OFFLINE_HTML`
- удалён legacy-флаг `fast` в `serve()`; используйте `richRequest: true`
- `request.url` в Node-адаптере больше не содержит Host; хост — `ctx.host`

Миграция: [docs/migration-3.0.md](docs/migration-3.0.md).

### feat

- **ui**: пакет `@angarika/ui` — компоненты, CSS-токены и `cn` без runtime-зависимостей
- **node**: опции `keepAliveTimeout`, `headersTimeout`, `requestTimeout`
- **core**: 405 + `Allow` для существующих путей с неподдерживаемым методом

### fix

- **node**: `request.url` собирается от константного origin; `Host` больше не меняет pathname, хост доступен как `ctx.host`
- **core**: wildcard допустим только последним сегментом; имя `:param` валидируется на регистрации
- **auth**: `leewaySeconds` проверяется до разбора токена и на старте `createJwtAuth`; `exp` сравнивается без переполнения
- **client**: канонический ключ типов; `JSON.parse` в `ws.ts` ловится с закрытием 1007; path-параметры разбираются по сегментам

### chore

- **packages**: `engines.node` и `sideEffects` у публикуемых пакетов
- **ci**: проверки `check:links`, `check:llms`, `check:generators` и Windows-матрица
- **docs**: синхронизация README/ROADMAP/api-reference, ADR 0011

## [2.2.4] - 2026-12-22

### feat

- **cli**: scan local imports for existing PWA routes (95a23bd)

## [2.2.3] - 2026-12-22

### feat

- **pwa**: check registerPwa options statically without executing app (7caa74b)

## [2.2.2] - 2026-12-22

### feat

- **db**: type ack/nack loss as QueueAckError (8491812)

## [2.2.1] - 2026-12-22

### fix

- **cli,hub**: cover review findings for route scan, hub storage and hints (b8e93e3)

## [2.2.0] - 2026-12-20

### feat

- **cli**: add ui recipe with dependency-free shadcn-style components (a155318)

### docs

- **frontend**: mark React and Vue adapters as published in 2.x (73b9834)

### other

- refactor(cli)!: drop Vue adapter and make the frontend React-only (cc242c8)

## [2.1.0] - 2026-12-20

### feat

- **testing**: add HTTP and WebSocket transport contract suites (c70b1d3)

### test

- **contracts**: add mail and migration store suites with memory adapters (cc79168)

## [2.0.1] - 2026-12-20

### fix

- **sqlite**: accept path in createQueue alongside filename (e683f38)

## [2.0.0] - 2026-12-20

### feat

- **cli**: validate actual app PWA options when side-effect free (6792794)

### fix

- address review CR findings for 2.0 (2e13d62)

### refactor

- **crypto**: move CryptoPort ownership from core to node (2f11f8e)
- **hub**: make root core-independent with optional feature peer (f277e78)
- **auth**: make JWT package core-independent (3e15eae)
- **mail**: own MailPort and make mail package core-independent (c6b5fe4)
- **core**: extract request pipeline and WS upgrade from App (b1f2c71)
- **core**: extract feature lifecycle host from App (2839319)
- **cli**: move PWA recipe to package and patch app via AST (8ae1ba0)
- enforce core peers and package layer boundaries (66741b7)
- rename render-react to @angarika/render (778a0d4)
- rename client-generator to @angarika/client (24ddce2)
- unify persistence contracts in @angarika/db (7c78256)
- fold CORS, rate-limit and metrics into core (bb0552e)
- unify SQLite adapters in @angarika/sqlite (f182c0a)

### docs

- align queue, sqlite and testing guides with 2.0 (600f296)
- refresh API reference summaries after package decoupling (8619c9f)
- remove private module details from public documentation (ec754e7)

### test

- **smoke**: verify packed CLI help with real dependencies (5e610f7)
- **api**: fingerprint declaration signatures in public API golden (cca4392)
- harden tarball smoke and report SQLite busy failures (f56462c)

> **Историческая запись публичной линии 1.x.** Часть упомянутых здесь
> модулей позже перенесена в приватный контур и не входит в 2.0.0.
> Записи сохранены для истории релизов, но не являются актуальной
> документацией, инструкцией по интеграции или перечнем публичных пакетов.
> Актуальный состав — в [README](README.md), переход — в
> [migration-2.0.md](docs/migration-2.0.md).

## [1.22.1] - 2026-12-19

### fix

- **create-angarika**: keep template gitignore in packed tarball (3e49143)

## [1.22.0] - 2026-12-19

### feat

- **docs**: snapshot type exports and generate API reference (d0ec7a4)
- **queue**: report worker stats and dead letters in feature health (d1ca3e3)
- **cli**: make scaffold pass the golden path (cd1e112)
- **features**: add queue-worker and hub pilot bindings (7cfdb30)
- add defineFeature lifecycle and pilot features (0fcd6a3)

### fix

- **cli**: support config functions and ignore non-code in style detection (5432428)
- **cli**: keep native CommonJS module.exports configs and apps (6020a98)
- **cli**: load .ts configs in CommonJS package scope (0e9da40)
- **cli**: register tsx hooks instead of unwrapping CJS interop (e22dd8a)
- **cli**: load TS entries only via tsx; ship deploy-check with pwa (b5d419d)
- **queue**: degrade health when DLQ stats fail (eacf62c)

### refactor

- move website and demo out of public repository (dcea974)

### docs

- **api**: reject star exports and align reference with dead_seq (673a33e)
- close framework finish criteria with public API golden (4fe4289)
- adopt optional ecosystem architecture (46b1151)
- clarify portal is optional convenience (b114255)
- adopt local admin and hosted portal architecture (0951dbb)
- adopt backend-to-fullstack adoption ladder (cd8d743)
- adopt composable architecture for autonomous replaceable packages (19ad0a9)
- inventory feature mounting and propose defineFeature contract (e1a0ef9)
- lock 1.x framework finish criteria (d6d6131)
- replace stale GitHub links with perelyaev/angarika (5a56784)
- capture launch timing calendar (0f58bfe)
- capture developer blog and promotion channels (1b2c57b)

### chore

- **api**: keep generated golden and reference out of prettier (da8a74b)
- finish autonomy preconditions for defineFeature (d195f71)

## [1.21.0] - 2026-12-19

### docs

- close 1.20.0 review nits (4614390)

### test

- **pwa**: accept default condition in exports snapshot (fc1b5c6)

### chore

- **exports**: enforce public package export maps (b213057)

## [1.20.0] - 2026-12-19

### feat

- **release**: verify published tarballs before tagging (03b6d09)

### refactor

- **pwa**: migrate IndexedDB to v4 and remove legacy dedupe paths (502a0bb)

### docs

- **pwa**: audit public exports and deprecate internals (d0cd39f)

## [1.19.0] - 2026-12-18

### feat

- **cli**: add angarika add pwa recipe (5809946)

### fix

- **cli**: close add pwa patch edge cases (622404b)
- **cli**: make add pwa app patcher conservative (e89011b)
- **cli**: harden add pwa wiring and safe defaults (0b53150)

### docs

- capture architecture review and priorities (4bf160e)
- record docs-site PWA design and live verification (45dc052)
- add canonical ecosystem roadmap (d3c62ea)

### other

- docs-site: add PWA with offline docs (docs-only) (da7193b)

## [1.18.1] - 2026-12-17

### fix

- hash empty legacy bodies during dedupe migration (ed79e05)
- offline queue scope/dedupe and browser review fixes (84ebf89)

## [1.18.0] - 2026-12-17

### feat

- durable payment events and offline queue hardening (202fd49)

## [1.17.2] - 2026-12-17

## [1.17.1] - 2026-12-17

### fix

- **pwa**: offline dedupe, idempotency header and lock-aware retry (30c3a54)

## [1.17.0] - 2026-12-17

### feat

- **pwa**: offline mutation queue with replay (f396dee)

## [1.16.1] - 2026-12-17

### fix

- **pwa**: precache offline and behavior test (7b2fef7)

## [1.16.0] - 2026-12-17

### feat

- **pwa**: manifest and service worker level A (fa8544e)

## [1.15.1] - 2026-12-16

## [1.15.0] - 2026-12-16

## [1.14.2] - 2026-12-16

## [1.14.1] - 2026-12-16

## [1.14.0] - 2026-12-16

## [1.13.1] - 2026-12-16

### docs

- request-id PWA and cache-key notes (91f6064)

## [1.13.0] - 2026-12-16

### feat

- **core**: request_id from inbound header (64f6e73)

## [1.12.1] - 2026-12-16

### test

- queue contract cleanup and docs nits (0f2b670)

## [1.12.0] - 2026-12-16

### feat

- **queue**: dlqRequeue with clone semantics (84c0cfa)

## [1.11.2] - 2026-12-16

### fix

- 503 diagnostics, DLQ reason and manifest validation (6078839)

## [1.11.1] - 2026-12-16

### docs

- sync queue attempts and fallback reason (00641c8)

## [1.11.0] - 2026-12-16

### feat

- **queue**: attempts and DLQ inspection (0a92605)

## [1.10.2] - 2026-12-16

### docs

- fix testing rows in both READMEs (a22698a)

## [1.10.1] - 2026-12-16

### docs

- sync testing package docs and speed up queue DLQ test (5f4dafb)

## [1.10.0] - 2026-12-16

### feat

- **testing**: queue contract suite for memory and sqlite (7a044da)

## [1.9.19] - 2026-12-15

### fix

- close nginx and manifest tails (b9cec83)

## [1.9.18] - 2026-12-15

### docs

- close final content nits (219f51d)
- deployment and faq pages (8ecf067)
- CLI command map and react hook example (89ba080)
- react page and routing queue corrections (5b209a6)
- accurate routing and queue pages (53eebcd)

## [1.9.17] - 2026-12-15

### fix

- **docs-site**: offset map loop style (3ba5a5a)
- **docs-site**: close residual accessibility and index nits (2c5c43b)

## [1.9.16] - 2026-12-15

### feat

- **cli**: shared build contract and watch clean false (8985f7d)

### docs

- accurate getting-started onboarding (3f785eb)

## [1.9.15] - 2026-12-14

### fix

- **docs-site**: search index tests and nits (254c1a9)

### docs

- record 1.9.14 search deploy (3449987)

## [1.9.14] - 2026-12-14

### fix

- **docs-site**: search page title (4e3d165)

## [1.9.13] - 2026-12-14

### feat

- **docs-site**: server-side docs search (108d73e)

### docs

- docs search design (b74bd6f)

## [1.9.12] - 2026-12-14

### feat

- **render**: add tsx ini nginx highlight languages (48694ab)

### test

- **docs-site**: expect highlighted code (0982b1d)
- **render**: retry watcher temp cleanup (1adf874)

### other

- favicon redirect absolute host (443a4c8)

## [1.9.11] - 2026-12-14

### feat

- **render**: highlight code in markdown build (e6da440)

### docs

- code highlighting design (1f7c6ee)

## [1.9.10] - 2026-12-14

### fix

- **docs-site**: address review nits (ab5b609)

### docs

- record docs-site deployment (dd2f150)

### other

- point monitoring at docs-site (8361a63)

## [1.9.9] - 2026-12-13

### feat

- docs-site MVP and custom 404 (97d2a03)

### docs

- finalize docs-site design (f790dcf)
- docs-site MVP design (df27bd6)

### test

- **docs-site**: asset version (6b06545)

## [1.9.8] - 2026-12-13

### style

- **render**: optional chain in fence close (35445c7)

## [1.9.7] - 2026-12-13

### fix

- **render**: fence close requires bare marker (c41e6f7)

## [1.9.6] - 2026-12-13

### fix

- **render**: ignore code blocks for markdown title (fc18758)

## [1.9.5] - 2026-12-12

### feat

- **render**: layouts and markdown pages (6cfb840)

### docs

- finalize layouts and markdown design (a32b8b4)
- layouts and markdown design (71d02a4)

## [1.9.4] - 2026-12-12

### test

- **render**: pin abort waits for build (a994922)

## [1.9.3] - 2026-12-12

### fix

- **cli**: load watchPages and test watch seam (0d21f7e)

## [1.9.2] - 2026-12-12

### feat

- **render**: watch mode for pages:build (700db75)

### fix

- **render**: lint watch build (0d8e727)

## [1.9.1] - 2026-12-10

### fix

- **render**: guard build dir and reject non-object props (9757eac)
- **render**: containment guard and object props (1b9e503)

## [1.9.0] - 2026-12-10

### feat

- **render**: react page renderer and pages:build (5b1b3be)

### docs

- finalize render design (581054a)
- page render design review (c0d3406)

## [1.8.4] - 2026-12-10

### test

- **cli**: transport error drains with exit 1 (03d2116)

## [1.8.3] - 2026-12-10

### test

- **queue**: BUSY branches and release guard (4a368b1)

## [1.8.2] - 2026-12-10

### fix

- **queue**: ownership ack and transient SQLITE_BUSY (d032dc8)

## [1.8.1] - 2026-12-10

### feat

- **cli**: queue:work with graceful drain (4b0fac1)

## [1.8.0] - 2026-12-09

### feat

- **queue**: durable sqlite queue 1.8 (cb71c88)
- app version in metrics for deploy (10dd66e)

### docs

- queue design review notes (bf982a7)
- queue-sqlite design review (052d89e)
- 1.8 roadmap and tickets (1775d1b)
- object route method literal and lowercase (3053b8f)
- 1.7.1 behavior notes (8dd7af9)

## [1.7.1] - 2026-12-09

### fix

- **cli**: object route method and index page (04ed016)

### test

- **cli**: route-scan conflict coverage and conventions docs (5cb2912)

## [1.7.0] - 2026-12-09

### feat

- **cli**: route-scan backlog extensions (3c0b441)

### behavior changes

- `route`-экспорт сохраняет `PUT`/`HEAD`/`OPTIONS` буквально; в 1.6 они
  коэрцились в `PATCH`/`GET`;
- мутации без `page.tsx` создают API-only роуты (`app/webhooks/create.ts` →
  `POST /webhooks`), а не игнорируются;
- `route`-экспорт страницы задаёт путь её колоцированным мутациям;
- изменение `route`-экспорта меняет `operationId` и может изменить OpenAPI.

Подробности: `docs/route-conventions.md`.

## [1.6.1] - 2026-12-09

### fix

- review finalization for 1.6.1 (d8aa53d)
- **websocket**: catch async handler rejections (1d919e6)
- **cli**: mask source literals and reuse core operationId (8e19c32)

### docs

- address external review brief findings (c684010)
- external review brief for 1.6.0 (0092b8f)

### test

- close migration review nits (9dfa96a)
- close auth/mail review nits (2810238)

## [1.6.0] - 2026-12-09

### feat

- **cli**: route scanner and route:list FILE/SOURCE (36dec2a)

### docs

- per-package code review packets (edf9fbe)

## [1.5.0] - 2026-12-08

### feat

- SQL migrations and db CLI commands (67e6854)

## [1.4.0] - 2026-12-08

### feat

- **cli**: dev --web with parallel Vite server (1a4cb88)

## [1.3.0] - 2026-12-08

### feat

- **frontend**: useSubscription for react/vue (828aa18)

## [1.2.0] - 2026-12-08

### feat

- **cli**: real generate client/openapi/mcp (32e884e)

## [1.1.0] - 2026-12-08

### feat

- **frontend**: react/vue adapters and add render command (07c2c38)

### test

- **cli**: derive version from package.json (8dc20ab)

## [1.0.2] - 2026-12-07

### feat

- **cli**: Artisan-style @angarika/cli MVP (a264b48)
- **core**: middleware response headers; feat: @angarika/cors (17dc241)

### refactor

- rename static-files to file-server (da4bf43)

### chore

- move repository links to perelyaev/angarika (97d3470)

### other

- feat!: rename packages to @angarika/* and serve/websocket API (6fd672e)

## [1.0.1] - 2026-12-07

### perf

- skip log object without sinks; health path without split (b6361c3)
- **rate-limit**: incremental sweep, p999 73x lower (3dcf243)
- **node**: fast path for single XFF (8021260)
- **metrics**: numeric request keys remove hot-path overhead (8cc35ad)

### test

- fix benchmark unused var (f658131)

### bench

- **static**: close O5, stat->fstat below 5% (813eed6)

### chore

- format release docs (c067b64)

### other

- HAProxy per-source connection limit (d4f1924)

## [1.0.0] - 2026-12-06

Single-node production baseline: 17 packages (16 `@angarika/*` + create).

### Added

- `@angarika/backend-rate-limit`: `RateLimitPort`, in-memory fixed window,
  `maxKeys`, contract suite;
- `@angarika/backend-metrics`: Prometheus text 0.0.4, build info, request
  histogram, loopback listener;
- `ctx.ip` + `ttrustedProxies`, security headers, `/livez` + `/readyz` в
  транспорте (вне IR/OpenAPI/клиента);
- HAProxy ingress с per-backend PROXY protocol и реальным IP, email-alerting
  через локальный Postfix, backup/restore, runbook, smoke.

### Changed (behavior)

- `RequestMetricsPort` финализирован: `recordRequest(status, durationMs,
channel, method)` + optional `recordContact`;
- demo default `PORT` 8787 → 8790;
- контактный rate limit считается до валидации/honeypot и на проде per-IP;
- `/healthz` удалён из пользовательских роутов — использовать `/livez`,
  `/readyz`.

### Known limitations

- внешний dead-man не подключён (нужен внешний аккаунт; heartbeat-lite есть);
- `angarika_ws_connections_active` — v1.x;
- HAProxy per-source connection limit — known risk, после 1.0;
- single-node: метрики/лимиты in-memory, нет HA/Redis.

## [0.12.0] - 2026-12-06

### Core

- дубликат path-параметра (`/a/:id/:id`) и коллизия `operationId`
  (`/users/:id` + `/users:id`) отклоняются на регистрации с обоими путями;
- wildcard-роуты исключены из проверки operationId: `/files/*` и `/files`
  остаются допустимой парой.

### Queue

- `createMemoryQueue({ maxSize })`: глубина ожидания ограничена, переполнение
  возвращает rejected Promise, а не теряет задачу;
- in-flight задача в лимит не входит; `maxSize` — не общий лимит работы;
- документация: отказ обязателен к обработке, heap не внедряли без профиля.

### MCP

- `maxResponseBytes` (по умолчанию 64 КиБ): превышение — JSON-RPC ошибка
  `-32001`, не усечение;
- коллизии `operationId` в `tools/list` — `TypeError` с обоими путями;
- защита работает и для IR, собранного не через `App`.

### Process

- `pnpm verify` гоняет тесты последовательно: параллельный прогон на Windows
  изредка ломал worker IPC, и «зелёный локально» снова стал бы отличаться от CI.

### Checks

**384 теста** в 17 наборах, `pnpm verify` — зелёный.

## [0.11.1] - 2026-12-06

### Client

- union в элементах массива генерируется как `(string | number)[]`, а не
  `string | number[]`;
- дубли path-параметров (`/a/:id/:id`) дают один аргумент и компилируемый
  метод; OpenAPI и клиент читают один IR одинаково;
- регрессионные тесты на оба случая.

### Core

- `validateResponse: false` на роуте теперь действительно отключает
  глобальный `validateResponses: true` (override, а не второй независимый
  флаг); семантика зафиксирована в `docs/architecture-decisions.md`.

### Release

- `isPublished` и проверка tarball повторяют сетевые запросы с backoff
  (5 попыток), чтобы ECONNRESET не завершал релиз;
- runbook для staged-пакета и финального тега — `docs/release.md`.

### Checks

- **377 тестов** в 17 наборах; `pnpm verify` — зелёный.

## [0.11.0] - 2026-12-06

### Mail

- Subject складывается по RFC 5322 и кодируется по RFC 2047 для не-ASCII;
  длинные encoded-words не разрезаются посреди base64/UTF-8.
- `SIZE N` из EHLO проверяется до `MAIL FROM`/`DATA`; без объявленного SIZE
  проверка пропускается.
- `requireTls: false` + AUTH даёт предупреждение о передаче `AUTH PLAIN`
  в открытом виде.
- **Breaking by default:** с 0.11.0 `requireTls` по умолчанию `true`.
  Сервер без STARTTLS отклоняется до `MAIL FROM`. Если ваш SMTP-сервер в
  доверенной сети без TLS — укажите `requireTls: false`.

### Auth

- `issuer`/`audience` проверяются только при заданных опциях; `aud` — строка
  или массив.
- `leewaySeconds` (по умолчанию 0; 30–60 с — разумная настройка) для clock skew.
- `expiresInSeconds` и `leewaySeconds` валидируются; просроченный токен
  отклоняется.

### Core

- dev-валидация ответа: `validateResponses: true` или `validateResponse: true`
  на роуте проверяет результат против response-схемы и пишет
  `response.validation` в логгер, не ломая ответ. По умолчанию выключено.

### Process

- `pnpm verify` — единый гейт (build + lint + typecheck + полный test),
  CI вызывает его же.
- 374 теста в 17 наборах (15 пакетов + demo + site).

## [0.10.2] - 2026-12-06

### fix

- **hub**: `SEND_CLOSED` убирает сокет из комнат немедленно (без ожидания dispose), `SEND_BACKPRESSURED` уходит в `onBackpressured`, исключение `send` больше не рвёт доставку остальным участникам
- **node**: rich-путь отменяет тело `Response` через `pipeline` — обрыв клиента возвращает file descriptor статики (регрессия fast-пути)
- **static**: dot-сегменты запрещены по умолчанию (`allowDotfiles` — явный список, `.well-known` разрешён); симлинк `index.html → каталог` больше не даёт бесконечную рекурсию
- **storage-sqlite**: подготовленные выражения кэшируются в полях вместо `prepare()` на каждый вызов
- **node-ws**: ping/pong-heartbeat (`heartbeatMs`, 30 с по умолчанию, 0 — выключить); reject-ответ принимает `Uint8Array`; `ws.subprotocol.none_selected` пишется, когда клиент предложил протоколы, а приложение не выбрало ни один (клиент по RFC 6455 обязан такой handshake отклонить)

### perf

- **core**: `Set` для query-массивов строится при регистрации роута, разбор query — один проход без `getAll()`

## [0.10.1] - 2026-12-06

### docs

- skip language switcher in llms description (c64e5f0)
- regenerate llms.txt after README updates (ef984de)
- English-first READMEs, Russian translation, neutral positioning (83891bf)

## [0.10.0] - 2026-12-06

### feat

- **storage**: SQLite StoragePort и контракт-сьют (d9ba59a)

## [0.9.0] - 2026-12-06

### feat

- **static**: Range для одного диапазона (0e0f765)

### perf

- **node**: fast-режим по умолчанию, richRequest opt-out (ff0e5ac)

### docs

- regenerate llms.txt для bench-доков (17d714f)

### test

- **client**: array query в сгенерированных типах (2a4c5a9)

### bench

- **static**: 1 МиБ — syscall-путь 3.1%, оптимизацию не делаем (1b3b435)
- **router**: изолированный замер match() и fast-vs-rich HTTP (78321a6)

## [0.8.1] - 2026-12-06

### fix

- батч B — parseBody, экранирование, close reason, SMTP, query arrays, sweep (ea551d2)
- **core,client**: кэш parseBody и экранирование пути (d90e291)
- **http,ws**: обрыв потока и hard-лимит backpressure (c3a700b)
- **ws**: не ронять процесс и ограничить размер сообщения (6bf56d3)

## [0.8.0] - 2026-12-06

### feat

- **hub**: history/replay на StoragePort (93543ca)

## [0.7.1] - 2026-12-06

### perf

- **core**: меньше аллокаций на горячем пути (534298b)

## [0.7.0] - 2026-12-06

### feat

- **queue**: QueuePort и in-memory очередь (307f193)

## [0.6.0] - 2026-12-06

### feat

- **storage**: StoragePort и memory-адаптер (a7eb2c6)

## [0.5.1] - 2026-12-06

### fix

- **release**: синхронизировать VERSION, OpenAPI и MCP (955cd56)

### docs

- **blog**: Atom-фид и README-блок (983f4c0)
- **blog**: статья «От схемы в IR до письма в ящике» (7d15451)
- **readme**: скриншот формы и CTA демо (639ff5e)

## [0.5.0] - 2026-12-05

### feat

- **site**: контактная форма на лендинге (1233c1f)

### docs

- **demo**: кейс формы, mail и DKIM (233b9dd)

## [0.4.0] - 2026-12-05

### feat

- **community**: CONTRIBUTING и PR-политика (fa9d05a)
- **contact**: demo@ и SMTP из env; honeypot — фейковый успех (c2ec698)
- **contact**: replyTo в MailMessage и POST /contact (1cf90b0)

### fix

- **demo**: отдавать index.html на / (71ea01e)

### docs

- **demo**: живое демо и приёмка (f7f9095)
- **site**: CTA на живое демо (7ff5f85)

### chore

- **demo**: regenerate client for / (fc6acbb)

## [0.3.0] - 2026-12-05

### feat

- 0.3.0 — tool descriptions, AGENTS.md, llms.txt (52e7398)

### test

- whitespace description и гейт llms.txt (55772c6)

### chore

- **release**: mail больше не first-release (99d31cb)

## [0.2.0] - 2026-12-05

### feat

- **mail**: MailPort и SMTP-клиент через submission-релей (4bdaf4c)

### ci

- GitHub Actions; ссылки на npm и GitHub в README (bb2e9a1)

### chore

- **release**: workspace:^ и тег после публикации (a54e2e3)
- **release**: подготовка 0.2.0 (e3bf622)
- **release**: mail в порядке публикации и README (b3dc4d3)
- метаданные пакетов и шаги adapter.ts (458f602)

## [0.1.0] - 2026-12-05

### feat

- **site**: /healthz; docs(deploy): whois, секреты, journald, WS за прокси (31fcb56)
- **site**: сайт на Angarika, playground и create-angarika-backend (ce2c419)
- **demo**: шесть артефактов из одной схемы, побайтовый гейт и smoke (2b613e3)
- **client**: wildcard-роуты в клиенте; MCP их пропускает (5259539)
- **client**: генератор клиента из IR (client/types/errors/ws) (e6d4995)
- **core**: errors в IR и аудит достаточности (шаг 4, аудит) (5d8dd7a)
- **dx**: release-скрипт и scaffold пакета (d953160)
- **static**: serveStatic — стриминг, ETag/304, traversal-защита (15) (33a97ef)
- **core**: messages в WS-опциях для клиент-генератора (7f91813)
- **hub**: комнаты, LocalBroker, авто-leave и WS-auth (14) (9b15291)
- **logging**: LoggerPort, stderr-реализация, одна запись на запрос (13.5) (3b6ce6f)
- **mcp**: readOnlyHint в tools/list (6bdf1c1)
- **mcp**: MCP-инструменты из IR (13) (533804a)
- **openapi**: генератор OpenAPI 3.1 из IR (12) (8085229)
- **node-ws**: батчинг записи через cork/uncork (11c) (5ad7b6e)
- **auth**: JWT HS256, nodeCrypto и base64url (142a1f2)
- **core**: контракты auth — guards, AuthPort, ленивый principal (0413301)
- **core**: словарь сообщений с частичным override (42bccfe)
- **core**: типизация схем, IR роутов и слияние Map в trie (da91a67)
- **core**: декларативная валидация через Standard Schema V1 (c802db0)
- sweep вместо closeIdleConnections и паритет WS на нативном транспорте (e4fc4d2)
- **node-ws**: нативный WebSocket-транспорт на ws (c1e2db2)
- App.upgrade, WS-роут в trie и MemoryTransport (9eda7fb)
- **node**: состояния сокета в реестре — idle/reading/writing/streaming/ws (2d6c073)
- **node**: graceful shutdown и транспортные тесты на сыром сокете (0e3eab6)
- стриминг в RawResponse, HEAD без тела, заморозка 404 (091e7f1)
- **node**: быстрый режим listen({ fast: true }) (4b0620a)
- **bench**: сравнение с Hono/Fastify/Express и диагностика Fetch-моста (9c6d9be)

### fix

- **release**: pnpm.cmd через shell на Windows (9bb1080)
- **release**: pnpm.cmd на Windows (03147bf)
- безопасные дефолты на границе и детерминированные отказы (ef25dc6)
- **release**: changelog включает не-conventional коммиты (8fb2575)
- **core**: дешёвый путь 4xx — Result-валидация без стека (3.5) (33f8798)
- **release**: bump+commit+tag одним шагом (fb03ec0)
- **auth**: exp в секундах, строгие roles, каноничный base64url (f713e0e)
- onDrain-эпизод в контракте, валидация схем на границе, api.md (a7a64dc)
- onDrain только после backpressure, AsyncSchemaError, query-дубли (a103610)
- конфликт имён параметров, строгий тест shutdown, дубль content-length (0adfc02)
- **core**: канал handshake-ответа, распределение ответственности, дроп очереди (c58f4e1)

### perf

- FastRequest классом, без parseBody на GET, заголовки одной аллокацией (0e16d36)
- ленивый state, pathname без парсинга URL, счётчик requestId, writeHead (a4b06cc)
- **core**: лёгкий Response для ctx.json/ctx.text + Content-Length в адаптере (307b442)
- **core**: не читать поток Response от ctx.json/ctx.text (9824ff6)
- **core**: кэшировать 404-ошибку без снятия стека на каждый запрос (cdc3634)

### refactor

- вынести Node-транспорт в @angarika/backend-node, переименовать ядро в @angarika/backend-core (4ee0a4a)

### docs

- **mail**: Rspamd и бэкапы сайта/почты (cd8756b)
- **mail**: собственный MX, info@, TLS, бэкап (9d4f427)
- ссылка на angarika.ru; release: OTP-серия и идемпотентность (9c02f1d)
- **deploy**: прод — https://angarika.ru, TLS-схема stream 443→8444 (b748972)
- **deploy**: фактический сервер, TLS после DNS; unit на /opt/node24 (21930a6)
- **deploy**: DNS-записи и сервер angarika.ru (7529839)
- **auth**: перепроверка прав на долгоживущих сокетах (a6ecfd3)
- принципы продукта и правила ревью (CONTRIBUTING, README) (117453a)
- объяснение эхо-бонуса 11c — группировка фреймов на входе (15b5db5)
- результат 11c - K=16 x6.5, writev 54.8% -> 22.7% (3ffa410)
- 11b отложен, 11c в очередь; условия возврата (3bc16cc)
- WS-базовая линия парсера фреймов (11a) - 9.9% (3e71e88)
- гейт 9b пройден — цена валидации 3.8% после generics (7be9239)
- цена валидации на VPS (~6% на POST) и проверка гипотезы стриминга (940a210)
- A/B реестра соединений и наблюдение про стриминг (798b7dc)
- Express в таблице бенчмарка на VPS — ~5x медленнее (f285719)
- актуальные цифры бенчмарка на VPS и micro3 (2ce55bc)

### test

- **static**: фаззинг чистого резолвера (seed 37/37, 200k) (78b4756)
- hub edge cases и пилотный фаззинг base64url/JWT (cfd3c6c)
- **auth**: регистр alg, exp строкой, отсутствие sub, битый UTF-8 (d0fde00)

### bench

- цена валидации (0.0%/0.8%) и дорогой путь 4xx (47c81d6)
- **hub**: broadcast N=16/100/1000, p50/p99 и гейт (5e400df)
- WS-эхо и профиль парсера фреймов (базовая линия 11a) (558cc21)
- сценарий validated (Zod) — цена валидации на том же приложении (5a81627)
- привязка серверов к CPU через SERVER_CPUS (taskset) и замеры на VPS (874d51d)

### chore

- не коммитить сводный бандл исходников (9e7c9d0)
- игнорировать временный файл сообщения коммита (c359022)
- убрать лишние lock-файлы из подпакетов (должен быть один корневой) (3af5667)
- каркас @angarika/core — роутер, middleware, контекст, ошибки, Node-адаптер (d1aa59e)

### other

- **core**: контракт WebSocket без реализации (a868aff)

### behavior

- объектная форма `route` сохраняет `method`; невалидный метод → `GET`;
- `index.page.tsx` трактуется как страница каталога (`/dir`, не `/dir/index`).

# Product v1.0: safety and operations decisions

> **Исторический документ.** Это срез продуктовых решений линии 1.x;
> структура пакетов и имена в нём устарели. Актуальная карта пакетов —
> [README](../README.md), переход на 2.0 — [migration-2.0.md](migration-2.0.md).

Граница: **single-node production**. Multi-node (Redis pub/sub, distributed
history, durable queue across processes) — v1.x.

## Package names

Все публикуемые пакеты живут в общем пространстве `@angarika/*`: префикс
`backend-` снят, имена в registry совпадают с документацией — `@angarika/core`,
`@angarika/node`, `@angarika/websocket`, `@angarika/storage-sqlite`,
`@angarika/cors`, `@angarika/client-generator` и т.д. `backend-` не
резервируется под будущие `@angarika/frontend-*`/`@angarika/cms-*`: пространство
имён общее. Единственный внескоуповый пакет — `create-angarika`.

## Rate limiting: port, not middleware list

`RateLimitPort` — async, как `StoragePort`. In-memory adapter — fixed window
по ключу; Redis adapter позже реализует тот же контракт.

- ключ по умолчанию — `ctx.ip`; приложение может задать свой;
- при отказе middleware бросает `HttpError(429, code: too_many_requests)`,
  а не молча пропускает;
- лимит и окно задаёт приложение; безопасного «универсального» числа нет;
- **fixed window** допускает до 2× лимита на стыке окон; это записано как
  свойство дефолта. Sliding window — отдельное решение по профилю;
- реализация обязана быть **атомарной по ключу**: Redis-адаптер делает один
  Lua `EVAL` над hash `{count, reset}`, а не read-modify-write. Общий
  контракт-сьют — `describeRateLimitContract` в `@angarika/testing`.

## Trusted proxy

- `trustedProxies` — список IP и CIDR (IPv4/IPv6), которым разрешено
  подставлять `X-Forwarded-For`: `['127.0.0.1', '10.0.0.0/8', '::1/128']`.
  Неверный адрес/префикс — ошибка старта.
- В список можно включать **только реальные reverse-proxy**: любой клиент,
  попавший в доверенный CIDR (особенно `/0`), сможет подставлять
  `X-Forwarded-For` и влиять на `ctx.ip`, rate limit и allowlist.
- IPv4-mapped IPv6 нормализуется к IPv4 (dotted/hex/expanded), включая CIDR:
  `::ffff:127.0.0.0/104` = `127.0.0.0/8`, `::ffff:0:0/96` = все IPv4.
  Mapped-префиксы `/33..95` отклоняются.
- Если peer не входит в список, `ctx.ip` — адрес сокета; заголовок
  игнорируется. Это защищает rate limit от подмены IP.
- Если входит — XFF читается справа налево, trusted-хопы пропускаются;
  клиент — первый untrusted. Add-hop по-прежнему не поддерживается.
- Если **вся** цепочка XFF состоит из доверенных адресов, клиентом считается
  самый левый элемент (он контролируется клиентом). Не добавляйте в
  `trustedProxies` широкие сети, если по `ctx.ip` принимаются решения.
- `trustedProxies` не включает HTTPS-детект: `req.secure` появится вместе с
  cookie-сессиями.

## Limits

- body — **1 МиБ** (уже в Node-адаптере), WS frame — 1 МиБ: один дефолт;
- headers — **16 КиБ** (`maxHeaderBytes`, Node default явно зафиксирован);
- URL/header сверх лимита Node отвечает 431 до приложения.

## Health and metrics

- `/livez` — процесс жив; `/readyz` — готов принимать трафик;
  пути зарезервированы, если health включён; при выключении — обычные
  пользовательские роуты.
- `/metrics` — Prometheus text format, без зависимостей; счётчики и
  гистограммы в отдельном пакете, не в ядре.
- health/metrics — следующие блоки; этот документ фиксирует формат заранее.

## SQLite backup

`cp app.sqlite` на живом WAL-файле — не бэкап. Runbook: `VACUUM INTO
'backup.sqlite'` или backup API `node:sqlite`, затем проверка восстановления
на чистом каталоге. Без проверки restore бэкап считается отсутствующим.

## Versioning

- 0.x — API может меняться, но breaking-изменения объявляются в CHANGELOG;
- 1.0.0 — freeze публичного API; перед ним минимум один релиз с deprecation;
- breaking = изменение дефолта поведения (как `requireTls`), удаление/переименование
  публичного API; новая опция — minor, фикс — patch.

## cli.scan-routes

Заведён тикет cli.scan-routes (P0): сканер app/**/page.tsx с AST-парсингом
экспортов без исполнения кода, деривация [seg]→:param, конфликт-детект с SOURCE,
route:list (--json/--filter/--verbose), operationId от пути. Акцепт: таблица на
тестовом проекте, тест-гвоздь на неизменность IR при переименованиях, зелёные
build/typecheck/test. Вне скоупа: рендер, revalidate, --diff.

## Ревью 1.6.0

Принят бриф ревью 1.6.0 (0092b8f): приоритеты и скоупинг подтверждены.
Находки по брифу: добавлены три regression-пункта из ревью 1.5.0
(key.pem в mail, engines для node:sqlite, структура create-angarika),
уточнён счётчик (22 пакета / 23 файла ревью), в бриф включён
страховочный контракт route-scan (operationId не зависит от переименований)
и точечный прогон cli-тестов. Ревью кода было заблокировано недоступностью
репозитория из окружения ревьюера; репозиторий публичный, подготовлен
review-архив.

### Ревью 1.6.0: результаты

- Приоритет 3 (route-scan): changes requested (парсинг сырых строк,
  вторая конвенция operationId) — исправлено; CLI 194 теста, verify зелёный.
- Приоритет 1 (частично): resolveClientIp, static, JWT, mail — approve.
- JWT nit: длина ключа теперь enforced (>=32 байта) + тест.
- Mail nit: добавлены регрессионные тесты CRLF-инъекций в to/from/subject/replyTo.
- Осталось: миграции, graceful shutdown/WS, React/Vue-хуки, semver-аудит core.

### Ревью 1.6.0: миграции — approve

Checksum/order/traversal/DDL-rollback/идемпотентность закрыты кодом и тестами.
Исправлены nit: тест DDL-rollback проверяет отсутствие таблицы; пустые
up.sql/seed.sql отклоняются. Остались: TOCTOU-сообщение при конкурентном
migrate, seed-checksum как задел. Приоритет 1 закрыт полностью.

### Ревью 1.6.0: shutdown/WS

Changes requested: async WS-хендлер ронял процесс через unhandled rejection —
исправлено (catch промиса, close 1011, тест). Nit: guard upgrade при
shutdown, unref drain-таймера и комментарий про cork исправлены;
shutdown-хуков в core нет by design (закрытие через listenHandle.shutdown).
Порядок остановки, race upgrade, slow-client/broadcast и утечки — закрыты.

### Ревью 1.6.0 завершено: approve

Хуки React/Vue — approve (StrictMode/SSR/утечки закрыты). Semver core:
задокументированный API 1.5.0 присутствует; добавлен golden-снапшот экспортов
(core/src/public-api.test.ts). Исправлен React mutate после unmount.
Бэклог: захват колбэков Vue (задокументирован), refetch-паритет,
exports core (v2), TOCTOU-подсказка, seed-checksum. Релиз 1.6.1.

### Ре-ревью route-scan 1.7.0

Changes requested: объектная форма
oute теряла метод (маскирование);
исправлено через resolveString + allowlist, тесты PUT и invalid->GET.
Заодно: index.page.tsx больше не даёт /dir/index; --verbose`nпомечен как app-only. Релиз 1.7.1.

### Ре-ревью route-scan 1.7.1 — approve

Регрессия объектной формы закрыта; index.page.tsx и --verbose — ок.
Nit: метод только строковым литералом (задокументировано); lowercase
нормализуется (тест добавлен).

## План 1.8

Зафиксирован roadmap-1.8.md: P0 — деплой 1.7.1, durable queue, queue:work;
P1 — render page.tsx и route-scan edge; P2 — storage-postgres, CLI v1.x, docs.

### 1.8.1 — деплой 1.7.1

Сервер обновлён до 1.7.1: новые имена пакетов, Node 24,
APP_VERSION=1.7.1 для build_info. Smoke 4x200, /healthz 404,
contact honeypot 200, метрика contact=1, build_info=1.7.1.

### 1.8.2 — дизайн и реализация queue-sqlite

Зафиксирован docs/design/queue-sqlite.md: схема jobs/DLQ, claim под
BEGIN IMMEDIATE + busy_timeout, фиксированное visibility-окно, backoff,
TTL DLQ, shutdown с release reserved, at-least-once и идемпотентность.
Реализован `@angarika/queue-sqlite` (в релиз 1.8.0): внутренняя миграция,
claim/visibility/backoff/DLQ, shutdown-release, `stats()`, 12 тестов.
Детали — docs/queue-sqlite.md.

### Ре-ревью queue-sqlite (1.8.1)

Changes requested: #ack удалял чужую резервацию (потеря задачи) —
исправлено на deleteOwned; тест переписан на takeover+сбой владельца.
SQLITE_BUSY теперь транзиентен в claim/nack/ack; CLI ловит reject
consumer и завершает drain с exit 1. Патч 1.8.2.

### Патч 1.8.3 — BUSY-тесты

Добавлены тесты claim BUSY и close/release BUSY; releaseReserved при BUSY
делает no-op (задачи вернутся по reserved_until).

### Патч 1.8.4 — transport-error test

Unit-тест с фейковой очередью: consume reject → error/stop, exit 1,
без unhandled rejection.

### 1.8.4 — дизайн render page.tsx

Зафиксирован docs/design/page-render.md: @angarika/render-react,
сборка TSX в .angarika/pages, data/validate/route/cache, SSR HTML,
ошибки/404/500, кэш no-store/force-cache, вне скоупа hydration/streaming/RSC.
Код не начат — ожидается ревью дизайна.

### Патч 1.9.1 — render safeguards

Containment-чек buildDir до rm (root/внутри/предок) + тест;
data() не-объект → 500 вместо пустых props; 19 тестов render.

### Патч 1.9.3 — watch CLI seam

loader возвращает watchPages (критический фикс: --watch был DOA);
watcher ставится до начальной сборки; abort ждёт in-flight build;
тесты: CLI→loader seam, ошибка→продолжение, fallback polling,
abort during build.

### 1.9.5 — layouts + markdown

docs/design/layouts-markdown.md: layout.tsx цепочкой, page.md как страница,
build kinds, markdown → HTML в layout, без MDX/frontmatter в MVP.
Реализовано в 1.9.5 (`@angarika/render-react`): `marked` в build-части, якоря
заголовков, `kind`/`file` в manifest, конфликт `page.md`+`page.tsx` с обоими
путями, default shell с escaped `<title>`, ошибка вложенного `<html>`,
debug-лог цепочки layout и watch `.md`. Тесты: 43 в render-react (включая
golden-снапшот markdown), route-scan/CLI видят `page.md`.

### Deploy docs-site (1.9.9)

`angarika.ru` переключён с `angarika-site` (8080) на `angarika-docs` (3002).
Smoke: `/healthz` 200, `/` 200, `/docs/getting-started` 200,
`/docs/queue` 200, неизвестный `/docs/nope` 404 в layout,
`/style.css` 200 immutable. `angarika-site` остановлен и disabled;
deploy-артефакты — `docs-site/deploy/`.

### Мониторинг после переезда docs-site

Prometheus переведён с остановленного `angarika-site` (9464/8080) на
docs-site `3002/healthz`; alert `AngarikaMetricsDown` теперь только demo.
Конфиги в репозитории синхронизированы с `/etc/prometheus`.

### Патч docs-site (1.9.10)

Закрыты nit 1–6: манифест с page/markdown без route → ошибка; trailing slash
301; `/docs` индекс; ASSET_VERSION генерируется из версии монорепо;
док о title при root layout; дизайн-док синхронизирован.

### 1.9.11 — дизайн подсветки кода

docs/design/code-highlight.md: highlight.js в build-части, marked renderer,
language-* + hljs, неизвестный язык plain, CSS темы в docs-site. Код не начат.

### 1.9.11 — подсветка кода и favicon

highlight.js 11.12.0 в build-части, marked renderer.code, языки + diff,
plain fallback, одна экранирующая точка, light/dark CSS-тема docs-site;
favicon.svg + nginx; тест ASSET_VERSION===package.json.

### Deploy 1.9.11

Docs-site пересобран и задеплоен: highlight.js 11.12.0, hljs-классы, light/dark
CSS, favicon.svg, /favicon.ico → https://host/favicon.svg; HTML smoke зелёный.

### Патч 1.9.12 — языки подсветки

Добавлены tsx (алиас typescript), ini, nginx; тесты всех трёх;
handler-тест html-fence; marked закреплён точно 18.4.1.

### 1.9.13 — дизайн поиска по докам

docs/design/docs-search.md: build-индекс из markdown-секций, SSR
`/docs/search?q=`, AND-токены, простой score, snippet+якорь, без JS.
Код не начат — ожидается ревью дизайна.

### 1.9.13 — поиск по докам

SSR `/docs/search?q=`: индекс из manifest (markdown), normalize один для
индекса/запроса, AND, сниппет из оригинала, inline code сохранён, интро без
якоря, nginx `/ .angarika` закрыт. Без клиентского JS.

### 1.9.14 — поиск: заголовок страницы

SSR `/docs/search` получил корректный `<title>` «Поиск — документация Angarika»;
smoke: q=очередь → 200, ссылка /docs/queue, q=нетутакого → сообщение,
/.angarika/ → 404. 1.9.13/1.9.14 задеплоены.

### 1.9.15 — поиск: тесты сборщика и nit-фиксы

sections/plain вынесены в search-index-lib и покрыты тестами
(pre/inline/секции/сущности); snippet fallback при NFKC-расхождении;
loadIndex lazy-once; total/limit в UI; тест q=<script>; докс выровнен.

### Контент: getting-started

Страница переписана под реальный шаблон create-angarika (src/app.ts, без
server.ts/build/route:list), добавлены 15-минутный онбординг, три curl-проверки,
самопроверка и troubleshooting. TOC синхронизирован.

### Патч 1.9.16 — контракт build-tooling

`BuildPagesApi` — общий тип пакета и CLI (type-only import, runtime остаётся
динамическим); watch передаёт `clean:false`, чтобы не стирать search-index;
ADR «порт со вторым адаптером» и roadmap 1.10/2.0 добавлены.

### Патч 1.9.17 — остаток CR

Убран артефакт `n{' '}` в layout; `@internal` у normalizeSearchText;
visually-hidden CSS; index-скрипт: root от скрипта, атомарная запись,
`<pre\b`, проверка route; server старт-чек search-index, data() → 503;
README про поиск/подсветку; snippet использует offset-map.

### Контент: routing и queue

Страницы переписаны: routing — index/method literal/API-only/конфликты;
queue — честная таблица memory vs sqlite (at-most-once/at-least-once),
QueuePort без ack/nack, retry/DLQ/visibility, worker и ограничения.

### Контент: routing CR + queue nits + react

Routing: регистр нормализуется только в объектной форме; string `'put /x'`
даёт GET — зафиксировано как осознанное исключение. Queue: heartbeat без
версии, FIFO memory vs sqlite. React: AngarikaProvider, peer <20, SSR без
гидратации, честные ограничения хуков. Docstring QueuePort уточнён.

### Контент: CLI + react micro-nit

CLI: полная карта команд (about/new/add/make/generate/db/queue), флаги,
fallbacks dev/build/start, коды выхода 0/1/2/3/130. React: пример использует
useAngarika(), провайдер больше не декоративный.

### Контент: deployment + faq

Deployment: реальный порядок build (pages:build → search:index → public → tsc),
systemd /opt/node24, nginx exact locations для CSS/favicon и запрет /.angarika/,
smoke и откат. FAQ: дубли at-least-once, обновление поиска, route:list,
ORM и границы single-node.

### Патч 1.9.18 — финальные nit-ы контента

README: 4-шаговый build, XFF=$remote_addr, 10 страниц; build-тест/дизайн-док
синхронизированы. Deployment: 503 только после старта, proxy_read_timeout 60s.
CLI: manifest-типы импортируются из build-pages вместо дублей.

### Патч 1.9.19 — последние хвосты

nginx-фрагмент: 60s без Upgrade/Connection; дизайн-док: полная цепочка
version → pages:build → search:index → public → tsc; невалидный manifest
build-pages → CliError, а не пустой manifest (+тест).

### 1.10.0 — контракт-сьют очереди

Добавлены describeQueuePortContract и describeAtLeastOnceQueueContract в
@angarika/testing; memory проходит базовый уровень, SQLite — оба. ADR 0002.

### 1.11.0 — attempts и DLQ-инспекция

QueueTask.attempts 1-based (memory=1, SQLite=claim), тест монотонности по
claim. SqliteQueue.dlqList({limit,cursor}) с payload/attempts/reason,
fallback visibility-timeout, base64url cursor, raw payload не падает.

### Патч 1.11.1 — doc/fallback хвосты

docs/queue.md: attempts в API; ADR: attempts/DLQ в утвердительной форме;
roadmap: следующий шаг requeue; kill-путь пишет канонический visibility-timeout.

### Патч 1.11.2 — 503 onError, DLQ reason, manifest validation

HttpError >=500 вызывает onError (диагностика 503); DLQ reason канонизирован
и покрыт expiry-тестом; CLI валидирует manifest.pages/hash; memory отдаёт
публичный QueueTask; сьют усилен (дубли, dead===1, calls===2, close/enqueue).

### 1.12.0 — dlqRequeue

dlqRequeue(id) → {taskId}, клон через enqueue, оригинал остаётся, attempts=1,
не идемпотентно. CannotRequeueError(raw_payload) для raw payload,
DlqNotFoundError(dlq_not_found). Тесты: две DLQ-записи, NotFound, raw,
пагинация. Плюс точный expiry-тест после ошибки и бенч search.

### Патч 1.12.1 — гигиена сьюта и доки

Сьюты memory/SQLite получили afterEach-реестр закрытия очередей; heartbeat
без версии; бенч search добавлен в индекс.

### 1.13.0 — request_id

Входящий x-request-id валидируется и сохраняется; невалидный заменяется.
Заголовок на всех ответах app.handle, включая ошибки; тело ошибки содержит
requestId. HttpError остаётся чистым; scoped-логгер отложен до бенча.

### 1.14.0 — контракт приватного платёжного модуля

Провайдер, закрытый статус, идемпотентность операции и HMAC-вебхук вынесены
в приватный модуль; публичный репозиторий не содержит его деталей.

### 1.15.0 — вебхуки, сквозной путь

Сквозной путь вебхука (проверка подписи по сырым байтам → durable enqueue →
consumer) и обработка неизвестных типов событий; детали платёжного контура —
в приватном модуле.

### 1.15.1 — restart и raw bytes

SQLite restart-тест durable consumer (тот же файл → duplicate, одна запись);
route читает arrayBuffer и передаёт все заголовки; оговорка о race в сьюте.

### 1.16.0 — PWA уровень А

@angarika/pwa: buildManifest и buildServiceWorker; force-cache →
stale-while-revalidate, no-store → network/offline; SW вне ядра.

### 1.17.0 — PWA уровень Б

OfflineQueue: IndexedDB-очередь мутаций, транзакция seq+insert, requestId по
маске ядра, deny-list заголовков с needsAuth, retry с transient headers,
классификация 2xx/4xx/5xx, Retry-After, backoff с cap/джиттером, Web Locks
и claim-fallback, ReplayResult.

### 1.17.1 — PWA уровень Б, дедуп и локи

idempotencyKey: отправка Idempotency-Key (имя настраивается) и клиентский
дедуп (method, url, ключ) через уникальный индекс; Retry-After не срезается
cap-ом; retry() под тем же локом с ожиданием; credentials same-origin;
onError для ошибок replay; now переснимается на итерации.

### 1.17.2 — hotfix перед публикацией

FastRequest получил arrayBuffer(); транспортный тест вебхука.
PWA: networkOnly объединяется с дефолтами /api и /auth; redirect: manual,
3xx → unauthorized; зарезервированные x-request-id/Idempotency-Key
вырезаются на enqueue.

### 1.18.0 — B2 и очередь уровня Б

Webhook endpoint/route: queue/onEvent, 200 после durable enqueue, сквозной
тест route → queue → consumer. Офлайн-очередь: барьер seq/continueOnFailures,
дефолтный ключ = requestId, scope/list/clear/discard, authHeaders, timeout
fetch/лока, TTL и очистка sent-тела, дедуп по телу, null при ошибке IDB,
статусный индекс. SW: waitUntil, navigate-fallback, фильтр кэшируемых
ответов, лимит кэша, иконка 192.

### 1.18.1 — hotfix после зондового ревью

Дедуп учитывает scope; get/discard/retry/clear ограничены текущим scope.
Тело sent-записи очищается, но `bodyHash` сохраняется — повтор того же ключа
и тела возвращает sent-запись; расхождение тела → TypeError. `retry`
использует `authHeaders()`. SW не удаляет precache при trim и не теряет
сетевой ответ при ошибке Cache API; `maxCacheEntries` валидируется.
Приватный платёжный контур: поля события берутся из проверенного API,
неизвестный статус → ignored без enqueue, ошибки API сохраняют тело ответа.

Совместимость 1.18.0: `OfflineStore`/`OfflineQueue` получили новые
обязательные методы; `buildManifest` требует иконки 192 и 512.

### docs-only — PWA на docs-site

docs-site подключил `@angarika/pwa`: `server.ts` генерирует
`/manifest.webmanifest` и `/sw.js` из `buildManifest`/`buildServiceWorker`,
версия SW — `manifest.hash` сборки страниц. Публичные HTML (`/`, `/docs/*`,
`/offline`) отдаются с `public, max-age=0, must-revalidate`; `/docs/search`,
404 и `/healthz` — `no-store`. SW прекашит `/`, `/docs`, `/offline`,
`/style.css?v=<ASSET_VERSION>`, `/favicon.svg` и PNG-иконки 192/512;
`/docs/search`, `/sw.js` и manifest остаются network-only. `/offline` —
markdown-страница, исключённая из поискового индекса. Nginx отдаёт `/icons/`
из `dist/public`. Публичные пакеты и версия монорепы не менялись (1.18.1).

### 1.19.0 — angarika add pwa

CLI получил цель `add pwa`: идемпотентный рецепт с `--dry-run`/`--json`/
`--force`, генерирует `src/pwa.ts` (`registerPwa`/`createPwaApp`,
`/pwa-register.js`), `pwa/offline.html`, PNG-иконки 192/512 и
`scripts/pwa-check.ts`; добавляет `@angarika/pwa`, `tsx` при необходимости и
скрипт `pwa:check`; консервативно подключает `registerPwa(app)` в
`src/app.ts` (лексер игнорирует комментарии/строки/шаблоны/regex; import
type не подавляет value-import). `--dry-run` при конфликте показывает
`conflict` без записи. Smoke проверяет MIME и cache-control manifest/sw,
`Service-Worker-Allowed`, `/pwa-register.js`, PNG-иконки, `/offline`,
precache, network-only `/api`/`/auth`, идемпотентность `registerPwa` и
подключение в `src/app.ts`. Дефолт безопасный: `force-cache` только для
`/offline`, `/icons`, `/pwa-register.js`; `/` и `/docs` — `no-store`, пока
публичные маршруты не включены явно. Браузерный E2E остаётся отдельной
приёмкой.

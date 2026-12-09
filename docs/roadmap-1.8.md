# Angarika 1.8 — план и тикеты

База: 1.7.1, 22 пакета, ревью 1.6–1.7 закрыто.
Цель 1.8: закрыть оставшиеся production-разрывы и начать DX-слой
«как в Next», не ломая single-node-контракт.

## Принципы

- Один тикет = одна причина изменения; breaking — только в major.
- Сначала deploy/надёжность, потом новые абстракции.
- Single-node остаётся дефолтом; HA/Redis — отдельные адаптеры.
- Каждый тикет: тест + docs + запись в CHANGELOG.

## Порядок

| #     | Тикет                                               | Приоритет | Зависит от |
| ----- | --------------------------------------------------- | --------- | ---------- |
| 1.8.1 | Деплой 1.7.1 на сервер и production-smoke           | P0        | —          |
| 1.8.2 | Durable queue: SQLite-адаптер, at-least-once        | P0        | —          |
| 1.8.3 | `angarika queue:work` + graceful shutdown           | P0        | 1.8.2      |
| 1.8.4 | Render `page.tsx` (React SSR)                       | P1        | 1.8.1      |
| 1.8.5 | route-scan edge: regex-литералы, optional catch-all | P1        | —          |
| 1.8.6 | `@angarika/storage-postgres`                        | P2        | 1.8.1      |
| 1.8.7 | CLI v1.x: completion, `config:show`, `make:command` | P2        | —          |
| 1.8.8 | Сайт/docs: конвенции, migration guide, примеры      | P2        | 1.8.4      |

---

## 1.8.1 — Деплой 1.7.1

**Зачем:** сервер всё ещё на коде до переименования/CLI; продукт и репозиторий
разошлись.

**Работы:**

- собрать site/demo из `main` (1.7.1);
- обновить зависимости на новые имена, dist, systemd unit;
- прогнать `/livez`, `/readyz`, контактную форму, метрики, алерты;
- зафиксировать версии в отчёте.

**Акцепт:**

- `node scripts/smoke.mjs` — 4×200;
- Prometheus видит build_info 1.7.1;
- письмо из контактной формы доставлено;
- старый `/healthz` — 404.

## 1.8.2 — Durable queue (SQLite)

**Зачем:** `@angarika/queue` in-memory, at-most-once; задачи теряются.

**Работы:**

- `@angarika/queue-sqlite`: таблица jobs (id, payload, attempts, available_at,
  locked_until, status), WAL;
- `enqueue`, `reserve` (visibility timeout), `ack`, `nack`/retry с backoff;
- конкурентные воркеры: `BEGIN IMMEDIATE`, lock по id;
- миграция таблицы через `@angarika/migrations`.

**Акцепт:**

- падение воркера после reserve → задача возвращается после timeout;
- повторный `ack` идемпотентен;
- два воркера не берут одну задачу;
- тесты на конкурентность и рестарт.

## 1.8.3 — `queue:work`

**Зачем:** без CLI-воркера очередь не эксплуатабельна.

**Работы:**

- `angarika queue:work --queue default --concurrency N --once`;
- discovery конфига, graceful SIGINT/SIGTERM: доработать текущую, не брать новые;
- `--json` статус, exit codes 0/1/3/130;
- docs/runbook: systemd unit.

**Акцепт:**

- воркер переживает SIGTERM без потери reserved-задач;
- `--once` обрабатывает пачку и выходит;
- e2e с SQLite-адаптером.

## 1.8.4 — Render `page.tsx`

**Зачем:** сканер страниц есть, рендера нет; «DX как в Next» без него не
закрыт.

**Работы:**

- `@angarika/render-react` (peer react): загрузка `page.tsx`, вызов
  `data`/`validate`, `renderToString`;
- HTML-ответ с `Content-Type`, streaming — P2;
- `cache`/`revalidate` — вне тикета (отдельный дизайн);
- CLI `render`/dev-интеграция — после пакета.

**Акцепт:**

- `app/products/[id]/page.tsx` рендерится в HTML;
- ошибки data/validate → 500/400 с логом, без утечки стека;
- SSR-тест без `window`;
- `route:list` и render используют один IR.

## 1.8.5 — route-scan edge

**Зачем:** оставшиеся nit из ревью.

**Работы:**

- regex-литералы в `maskSource` (не считать `/.../` комментарием);
- `[...x]` vs `[[...x]]`: различить обязательный/optional catch-all;
- тест на кавычку/слэш в path и на regex до export;
- при необходимости — `routeValue` только литералы (уже задокументировано).

**Акцепт:**

- ложных override из regex нет;
- optional catch-all отличим в IR;
- без регрессий 1.7.x.

## 1.8.6 — storage-postgres

**Зачем:** single-node SQLite — не единственный сценарий.

**Работы:**

- `@angarika/storage-postgres` по правилу `storage-<engine>`;
- `pg`, пул, параметризованные запросы, TTL;
- миграции через тот же runner.

**Акцепт:**

- контракт-сьют storage проходит на Postgres;
- утечек соединений нет;
- отдельный пакет, тяжёлые deps только в нём.

## 1.8.7 — CLI v1.x

- `completion bash|zsh|fish`;
- `config:show --json`;
- `make:command` для плагинных команд;
- Windows CI smoke для spawn/сигналов.

## 1.8.8 — Документация

- `docs/route-conventions.md` — уже есть;
- migration guide 1.6→1.8;
- пример «backend + web + render»;
- обновить `product-v1.md` и README.

## Вне 1.8

- HA/Redis rate-limit, multi-node hub;
- scheduler/cron;
- `exports`-поле core (только v2);
- полный SSR-фреймворк с роутером;
- публикация статьи.

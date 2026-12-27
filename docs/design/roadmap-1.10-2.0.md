# Roadmap 1.10 / 2.0 — архитектурный остаток

Короткая фиксация после внешнего арх-ревью. Не обещание сроков; порядок
приоритетов.

## 1.10

1. **Контракт-сьют очереди + таблица гарантий.**
   In-memory и SQLite имеют разную семантику (at-most-once vs at-least-once).
   Таблица в доке есть; в 1.10 добавлены `describeQueuePortContract` и
   `describeAtLeastOnceQueueContract` в `@angarika/testing`, SQLite проходит
   оба уровня. В 1.11 добавлены `attempts` и `dlqList`; следующий шаг —
   requeue из DLQ (1.12).
2. **Релизы без пиннинга всех пакетов из docs-site.**
   Приватный `docs-site` на `workspace:*` не должен поднимать 24 публикуемых
   пакета. Считать, сколько релизов были фреймворковыми; changesets — кандидат.
3. **Эксплуатационный патч:** CIDR для `trustedProxies` (сделано в 3.10),
   stdout-логгер по умолчанию в `serve()` (сделано в 3.11). noindex/limit_req
   для docs-site живёт в отдельном web-репозитории, не в публичном пакете.

## 2.0

- разрез `App` (God-class ~1000 строк): единый конструктор ответов уже сейчас,
  pipeline вынесен в `request-pipeline.ts`, `app.ts` — около 400 строк;
- единая модель маршрутов: файловая конвенция — генератор поверх того же IR,
  зафиксировано в [route-model.md](route-model.md);
- render split: runtime-handler vs build-tooling, когда появится второй
  потребитель build-tooling;
- R1 `@angarika/approuter`: сканер `src/app` с `page`/`layout`/`route` и
  диагностикой конвенции (сделано в 3.14);
- OpenTelemetry-хук (generic `TracerPort` добавлен в 3.12);
- `node:sqlite`: пин engines + CI-проверка отсутствия ExperimentalWarning
  (добавлено в 3.12: `check:node-sqlite` в `verify`);

## Не делаем сейчас

- спекулятивные `CryptoPort`/`ValidatorPort`;
- изменения публичного API 1.x без golden-снапшота;
- «универсальный» порт очереди без таблицы гарантий.

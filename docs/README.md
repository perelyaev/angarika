# Документация Angarika

Это карта документации в репозитории. Публичный сайт с руководствами и
туториалами — [angarika.ru/docs](https://angarika.ru/docs).

## С чего начать

- [Quick start (English)](./quick-start.en.md) — минимальное API-приложение и
  первые маршруты.
- [Основной README](../README.md) · [README на русском](../README.ru.md) —
  установка, пакеты, позиционирование.
- [API reference](./api-reference.md) — публичные точки входа и экспорты.
- [Гарантии адаптеров](./adapter-matrix.md) — что именно обещают адаптеры.
- Примеры: [hello-api](../examples/hello-api/README.md) — минимальный API;
  [postgres](../examples/postgres/README.md) — PostgreSQL, outbox и
  транзакционная граница.

## По задачам

| Тема                 | Документ                                                                                                               |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Маршруты и конвенции | [route-conventions.md](./route-conventions.md)                                                                         |
| Рендеринг страниц    | [page-render.md](./page-render.md), [frontend.md](./frontend.md)                                                       |
| Блоки и контент      | [blocks.md](./blocks.md)                                                                                               |
| Админка и консоль    | [admin.md](./admin.md), [console.md](./console.md)                                                                     |
| Настройки            | [settings.md](./settings.md)                                                                                           |
| Данные и хранилища   | [storage.md](./storage.md), [migrations.md](./migrations.md), [postgres.md](./postgres.md), [redis.md](./redis.md)     |
| Очереди              | [queue.md](./queue.md), [queue-sqlite.md](./queue-sqlite.md)                                                           |
| Аутентификация       | [auth.md](./auth.md)                                                                                                   |
| MCP                  | [mcp.md](./mcp.md)                                                                                                     |
| PWA                  | [pwa.md](./pwa.md)                                                                                                     |
| Наблюдаемость        | [logging.md](./logging.md), [metrics.md](./metrics.md), [tracing.md](./tracing.md)                                     |
| CLI                  | [cli.md](./cli.md)                                                                                                     |
| Бэкапы               | [backup.md](./backup.md)                                                                                               |
| Миграции версий      | [migration-2.0.md](./migration-2.0.md), [migration-3.0.md](./migration-3.0.md), [migration-4.0.md](./migration-4.0.md) |

## Внутренние и исторические материалы

Следующие каталоги относятся к процессу разработки Angarika, а не к
публичному руководству пользователя. Они сохранены в репозитории для
прозрачности и истории:

- `design/` — архитектурные планы и рабочие design-заметки;
- `adr/` — Architecture Decision Records;
- `reviews/` — материалы внутренних и внешних ревью;
- `marketing/` — заметки о запуске и каналах;
- `bench/` — исходники бенчмарков;
- `full-source-parts/` — сгенерированные приложения к полному исходнику.

Публичная документация должна жить в `docs/` и на сайте отдельно от этих
материалов; не добавляйте внутренние планы и переписку в пользовательские
разделы.

## Версии и источники

Пакеты версионируются независимо (changesets); см.
[release-packages.md](./release-packages.md). Документация пока не имеет
отдельных каталогов по major-версиям — это запланировано вместе с публичным
docs-site. Исторические migration-гайды сохраняются в корне `docs/`.

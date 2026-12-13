# CLI

`angarika` — единственная точка входа для проекта: диагностика, генерация,
сборка страниц, миграции и воркеры. Команды работают из корня проекта, где
лежит `angarika.config.ts`.

## Частые команды

```bash
angarika doctor          # Node, strict TS, app, версии пакетов
angarika dev             # scripts.dev или node --watch
angarika build           # scripts.build или tsc
angarika start           # scripts.start или node dist/server.js
angarika pages:build     # app/**/*.tsx и page.md → .angarika/pages
angarika pages:build --watch
```

`pages:build --watch` пересобирает страницы при изменениях `.ts`/`.tsx`/`.md`;
`--json` отдаёт JSON lines `{event:'build'|'error'}`.

## Маршруты и IR

```bash
angarika route:list
angarika route:list --json --filter docs
angarika route:list --verbose
```

Сканер читает `app/` без исполнения кода: `page.tsx`, `page.md`, мутации
`create.ts`/`update.ts`/`remove.ts`. `--filter` ищет по файлу, методу, пути и
`operationId`. Ошибка «путь + метод» валит команду с обоими файлами.

## Проверка проекта

```bash
angarika generate:openapi --check
angarika generate:client
angarika db:status
angarika db:migrate
```

`generate:*` требуют пакет-генератор в зависимостях проекта и конвертер схем
(zod или `generators.toJsonSchema`). `db:*` поддерживают SQLite-драйвер;
`db:status` не создаёт файл БД. Ошибки конфига и зависимостей — exit 3 с
действием, ошибки выполнения — exit 1.

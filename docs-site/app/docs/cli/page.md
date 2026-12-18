# CLI

`angarika` — одна точка входа: создание проекта, диагностика, маршруты,
генерация, миграции, страницы и воркеры. Большинство команд требуют
`angarika.config.ts` в проекте; `help`, `about`, `new` работают без него.

```bash
npx angarika help
npx angarika help route:list
```

## Частые команды

| Команда                                                | Что делает                                                   |
| ------------------------------------------------------ | ------------------------------------------------------------ |
| `about`                                                | версия CLI, `contractVersion`, Node/платформа                |
| `doctor`                                               | Node, strict TS, app-модуль, зависимости, генераторы         |
| `new my-app`                                           | создать проект через `create-angarika` (`--dir`)             |
| `add render react\|vue`                                | добавить `web/` и Vite-интеграцию                            |
| `add pwa`                                              | manifest, service worker, `/offline`, иконки и `pwa:check`   |
| `dev`                                                  | `scripts.dev` проекта; `--web` — ещё и Vite; `--port/--host` |
| `build`                                                | `scripts.build` или fallback `tsc -p tsconfig.json`          |
| `start`                                                | `scripts.start` или `node dist/server.js`                    |
| `route:list`                                           | IR/страницы без запуска сервера                              |
| `pages:build`                                          | `app/**/*.tsx` и `page.md` → `.angarika/pages`               |
| `make:route` / `make:middleware`                       | шаблоны в `src/routes`/`src/middleware`                      |
| `generate:client` / `:openapi` / `:mcp`                | артефакты из IR                                              |
| `db:migrate` / `db:status` / `db:rollback` / `db:seed` | SQLite-миграции                                              |
| `queue:work`                                           | обработка durable-очереди                                    |

```bash
angarika make:route "User Profile" --method POST
angarika make:middleware auth --dir src/custom
angarika pages:build --watch
angarika queue:work --once
```

`pages:build` принимает `--root`, `--build-dir`, `--watch`, `--json`
(JSON lines `build`/`error`). Watch пересобирает `.tsx`/`.md`, но **не**
пересобирает поисковый индекс docs-site: после правок — `search:index` или
перезапуск.

## Маршруты и IR

```bash
angarika route:list
angarika route:list --json --filter docs
angarika route:list --verbose
```

Если есть `app/`, источник — сканер страниц: `page.tsx`, `page.md`, мутации
`create.ts`/`update.ts`/`remove.ts`. `--filter` ищет по FILE/METHOD/ROUTE/
SOURCE/operationId; `--verbose` добавляет operationId/cache/tags. Без `app/`
источник — `app.routes()` (IR). Дубль «путь + метод» валит команду с обоими
файлами.

## Проверка проекта

```bash
angarika generate:openapi --check
angarika generate:client --out src/api
angarika generate:mcp
angarika db:status
angarika db:migrate
angarika db:rollback --steps 2
```

- `generate:*` берут пакет-генератор из зависимостей проекта; конвертер схем —
  `generators.toJsonSchema` или zod по умолчанию. `--check` не пишет файлы и
  возвращает `exit 1` при расхождении; `--out` переопределяет путь.
- `db:status` не создаёт файл БД; `db:rollback` по умолчанию откатывает одну
  миграцию, `--steps N` — N последних; `db:seed` выполняет `seeds/*.sql`.
- `queue:work` требует `@angarika/queue-sqlite` и `queue.handler` в конфиге;
  без пакета — exit 3 с командой установки.

## Коды выхода

| Код   | Значение                                |
| ----- | --------------------------------------- |
| `0`   | успех                                   |
| `1`   | ошибка выполнения/расхождение `--check` |
| `2`   | ошибка аргументов                       |
| `3`   | конфиг/зависимости/окружение            |
| `130` | повторный SIGINT/SIGTERM                |

`--json` errors идут в stderr как `{ error, code }`; успешный JSON — в stdout.

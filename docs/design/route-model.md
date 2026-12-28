# Единая модель маршрутов

Статус: зафиксировано для 2.0. Документ описывает рантайм-роутер
`@angarika/core` и файловую конвенцию `app/`. `layout` уже собирается
`@angarika/render`/`pages:build`, но в IR маршрутов не участвует; `route.ts`
и острова — планируемые расширения ([adr-routing.md](../adr-routing.md)),
сканер `src/app` — `@angarika/approuter` (R1).
Полные правила файлов — [route-conventions.md](../route-conventions.md).

## Канонический IR

Единственная модель маршрута — `RouteInfo` из `@angarika/core`:

```ts
interface RouteInfo {
  method: Method;
  path: string; // шаблон: /users/:id, /files/*
  schemas?: RouteSchemas;
  guards?: readonly GuardInfo[];
  description?: string;
  messages?: WebSocketMessageSchemas;
  errors?: readonly ErrorCode[];
}
```

`App.routes()` отдаёт этот IR. Из него работают OpenAPI, клиент, MCP,
`route:list` (когда приложение импортируется) и документация. Схемы и guards
живут в IR, а не в отдельном описании.

Правила путей:

- `:name` — параметр одного сегмента, `*` — остаток пути;
- `path` — всегда шаблон, а не конкретный URL: `/users/123` в IR выглядит как
  `/users/:id`;
- метод — один из `GET/POST/PUT/PATCH/DELETE/HEAD/OPTIONS`; WS — такой же
  `Method` в том же Router/IR, но в OpenAPI не попадает.

## Файловая конвенция — генератор того же IR

`app/` — не второй роутер. CLI-сканер (`route-scan`) читает файлы и строит
**build-time проекцию** IR:

| Файл                                     | Метод       | Путь         | SOURCE       |
| ---------------------------------------- | ----------- | ------------ | ------------ |
| `app/page.tsx` / `app/page.ts`           | `GET`       | `/`          | `convention` |
| `app/about/page.md`                      | `GET`       | `/about`     | `convention` |
| `app/users/[id]/page.tsx`                | `GET`       | `/users/:id` | `convention` |
| `app/users/[id].page.tsx`                | `GET`       | `/users/:id` | `legacy`     |
| `app/webhooks/index.page.tsx`            | `GET`       | `/webhooks`  | `legacy`     |
| `app/users/create.ts`                    | `POST`      | `/users`     | `convention` |
| `app/users/update.ts`                    | `PATCH`     | `/users`     | `convention` |
| `app/users/remove.ts`                    | `DELETE`    | `/users`     | `convention` |
| `app/**/page.tsx` + `export const route` | из экспорта | из экспорта  | `override`   |

`route`-экспорт живёт **в файле страницы**, а не в отдельном `.route.ts`:
`export const route = 'GET /custom/:id'` или
`{ method: 'PUT', path: '/custom/:id' }`. `route.ts` как отдельный JSON-API
файл — планируемое решение 9 ADR, не текущая конвенция.

До 2.0 публичные типы сканера (`ScannedRoute.route`) и `@angarika/render`
(`PageRoute.route`) остаются на `route`; `path` — канонический в IR и JSON
`route:list`.

Сканер превращает `[...seg]`/`[[...seg]]` в `*seg`, тогда как ядро принимает
только `*` (остаток пути). Это осознанное расхождение сканера: файловые
wildcard-страницы обслуживает page-handler, а не прямой `app.get`; при
регистрации такого пути в Router его нужно нормализовать.

## Инварианты

1. `operationId` считается одной функцией `operationIdOf` для файлов и
   рантайма — генераторы не изобретают свои имена.
2. Конфликт «метод + путь» ловится и в сканере (`RouteConflictError`, с обоими
   файлами и SOURCE), и в рантайм-роутере при регистрации (сообщение называет
   метод и путь; второго источника у Router нет).
3. **Целевое состояние 2.0:** страницы и мутации регистрируются через общий
   `App` API. Сейчас страницы монтируются одним catch-all
   `app.get('/*', pageHandler)`, а мутации остаются build-time декларациями;
   рантайм не знает, что маршрут пришёл из файла.
4. `route:list` сканирует файлы, не импортируя приложение: импорт может
   поднимать конфиг/побочные эффекты. Приоритет: `app/` → `src/app` через
   `@angarika/approuter` → `app.routes()`. Пустой/посторонний `src/app` не
   скрывает IR-проект: при отсутствии маршрутов команда откатывается к IR.
5. JSON `route:list` единый по форме: `method`, `path` (канонический шаблон),
   `route` (совместимый алиас), плюс ветковые поля:
   - IR: `guards?`, `description?`;
   - `app/`: `file`, `source`, `operationId`, `exports`, `cache?`, `tags?`.
   - `src/app`: `kind`, `file`, `layouts`, `operationId?`.

## Почему сканер, а не импорт App

Статус моделей: `app/` — legacy-конвенция, `src/app` — целевая. До
runtime-интеграции R1 обе живут в IR; третий генератор должен учитывать
`route.path`/`method` и не зависеть от источника.

- `pages:build` и `route:list` должны работать до запуска сервера и без
  побочных эффектов `app.ts` (DB, env, listen);
- сканеру нужны только файлы и статически читаемые экспорты;
- рантайм остаётся источником правды для схем/guards: если файл не
  зарегистрировал маршрут, его не будет в `App.routes()`.

## Границы

- Сканер не исполняет пользовательский код; схемы и guards он не выводит.
- Отдельного JSON-манифеста IR в 2.0 нет: `pages:build` пишет страницы,
  `layout`/`module`-записи и `manifest.json` (версия, kind, file, SHA-256), а
  `route:list` остаётся диагностикой.
- Render split (runtime-handler vs build-tooling) — отдельный пункт roadmap;
  этот документ фиксирует только маршруты.

# CLI Angarika

`@angarika/cli` — одна команда `angarika` для проекта на Angarika: посмотреть
IR-маршруты, создать файл роута или middleware, добавить фронтенд
(`add render`) или PWA (`add pwa`), сгенерировать артефакты из IR (`generate:*`), применить
SQL-миграции (`db:*`), обработать durable-очередь (`queue:work`), проверить
проект (`doctor`) и запустить `dev`/`build`/`start` через скрипты проекта.

- **Runtime-зависимости**: `create-angarika` (команда `new`), `tsx`
  (загрузка `angarika.config.ts` и app-модуля с импортами `./x.js` → `./x.ts`,
  чего Node type-stripping не умеет), `@angarika/core` (route-scan и типы),
  `@angarika/pwa` (Node-only подпуть `./cli` с рецептом PWA) и `typescript`
  (AST-патчер `app.ts`). Остальное — только `node:*`.
  Фронтенд-адаптер `@angarika/react` CLI не
  тянет: `add render` лишь пишет файлы `web/`. Пакеты-генераторы и конвертер
  схем (`generate:*`) тоже берутся из проекта, а не из зависимостей CLI.
  Так же и `db:*`: `@angarika/db` и драйвер
  (`@angarika/sqlite`) резолвятся из `node_modules` проекта.
  `queue:work`: `@angarika/sqlite` — тоже зависимость проекта.
- **Не запускает сервер**: `route:list` и `doctor` импортируют только
  app-модуль, а `listen`/`serve` на верхнем уровне — ошибка, а не побочный
  эффект.
- **Публичный контракт** `contractVersion = 1`: `defineCommand`,
  `defineConfig`, типы `Command`/`CommandContext`/`OptionSpec`/`ArgSpec`,
  `CommandRegistry`, коды выхода `0/1/2/3/130`.

## Установка

```bash
npm i -D @angarika/cli
npx angarika help
```

Глобальная установка (`npm i -g @angarika/cli`) тоже работает, но в проекте
CLI полезнее как devDependency: версия едет вместе с проектом.

## Конфиг

CLI нужно знать, какой модуль является приложением:

```ts
// angarika.config.ts
import { defineConfig } from '@angarika/cli';

export default defineConfig({
  app: './src/app.ts',
  // необязательно: каталоги для make:*
  // routesDir: 'src/routes',
  // middlewareDir: 'src/middleware',
  // необязательно: база для db:*
  // database: {
  //   driver: 'sqlite',
  //   filename: './data/app.sqlite',
  //   migrations: 'migrations',
  //   seeds: 'seeds',
  // },
});
```

`src/app.ts` создаёт приложение и **не запускает сервер**:

```ts
import { createApp } from '@angarika/core';

export const app = createApp().get('/health', () => ({ ok: true }));
```

Запуск сервера — отдельный файл:

```ts
// src/server.ts
import { serve } from '@angarika/node';
import { app } from './app.js';

const handle = serve(app, { port: 3000 });
await handle.ready();
```

### Discovery

Порядок поиска конфига:

1. `--config <path>` (относительно cwd);
2. переменная окружения `ANGARIKA_CONFIG`;
3. `angarika.config.ts` → `angarika.config.mjs` → `angarika.config.js` вверх от
   cwd;
4. ближайший `package.json` с полем `angarika` — либо объект конфига, либо
   строка-путь к конфиг-модулю.

Если ничего не найдено, команды, которым нужен конфиг, завершаются с кодом
`3` и списком проверенных мест.

`.ts`-конфиг и `.ts`-app грузятся через `tsx` (esbuild): допустим любой
TypeScript, включая `enum` и `namespace`, а локальные импорты `./x.js`
резолвятся в `./x.ts`. Нативные `.js/.mjs` грузятся Node напрямую; если такой
модуль импортирует локальный TS, CLI повторяет импорт через `tsx` только на
ошибке резолва, а не на рантайм-сбое.

Модуль конфига экспортирует `default` или `config` — объект или функцию,
возвращающую объект; обе формы работают и в `.ts`, и в `.mjs`. `defineConfig`
лишь типизирует и валидирует `app`.

Если модуль экспортирует и `default`, и `config`, берётся `config`. В нативном
CJS поддерживаются `module.exports = { app }`, `exports.config = ...`,
`exports.default = ...` и `module.exports = { default: X }`; `module.exports`
без собственного `default` считается пользовательским экспортом и не
разворачивается.

## Команды

| Команда            | Что делает                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------------- |
| `help [command]`   | Справка по CLI или конкретной команде                                                       |
| `about`            | Имя, версия, `contractVersion`, Node/платформа, ссылки                                      |
| `route:list`       | IR приложения таблицей; `--json` — машинный формат                                          |
| `make:route`       | Создать `src/routes/<name>.ts` по шаблону `register<Name>Route`                             |
| `make:middleware`  | Создать `src/middleware/<name>.ts` по шаблону `<name>Middleware`                            |
| `doctor`           | Диагностика проекта: Node, strict TS, app, версии, WS, генераторы                           |
| `add`              | Добавить интеграцию: `add render` (React + `web/`), `add ui` (shadcn-компоненты), `add pwa` |
| `new`              | Создать проект через `create-angarika` (runtime-зависимость)                                |
| `dev`              | `script "dev"` или `node --watch`; `--web` — ещё и Vite из `web/`                           |
| `build`            | `script "build"` проекта или fallback `tsc -p tsconfig.json`                                |
| `pages:build`      | `app/` или `src/app/` → `.angarika/pages` (`@angarika/render`)                              |
| `start`            | `script "start"` проекта или fallback `node dist/server.js`                                 |
| `generate:client`  | Клиент из IR → `src/generated/client/` (`--out`, `--check`)                                 |
| `generate:openapi` | OpenAPI 3.1 из IR → `openapi.json` (`--out`, `--check`)                                     |
| `generate:mcp`     | MCP-инструменты из IR → `mcp-tools.json` (`--out`, `--check`)                               |
| `db:migrate`       | Применить ожидающие SQL-миграции (`database` в конфиге)                                     |
| `db:status`        | Applied/pending по каждому файлу; БД не изменяется                                          |
| `db:rollback`      | Откатить последние миграции (`--steps N`, по умолчанию 1)                                   |
| `db:seed`          | Выполнить `seeds/*.sql` из `database.seeds`                                                 |
| `queue:work`       | Воркер durable-очереди (`@angarika/sqlite`); `--once`                                       |

## Глобальные флаги

| Флаг              | Смысл                                              |
| ----------------- | -------------------------------------------------- |
| `--config <path>` | Путь к конфигу (иначе discovery)                   |
| `--json`          | Данные в stdout в JSON                             |
| `--no-input`      | Без интерактивных вопросов                         |
| `--yes`           | Согласиться со значениями по умолчанию             |
| `--dry-run`       | Показать план, ничего не менять                    |
| `--force`         | Перезаписать существующий файл (`make:*`)          |
| `--no-color`      | Отключить ANSI-цвета (либо `NO_COLOR` в окружении) |
| `--help`, `-h`    | Справка                                            |
| `--version`, `-v` | Версия                                             |

Правило потоков: **stdout — данные, stderr — логи и ошибки**. Исключение —
`dev`/`build`/`start`: stdout принадлежит дочернему процессу, а план запуска
при `--json` пишется в stderr. Ошибка при `--json` — JSON-объект
`{ "error": "...", "code": N }` в stderr.

### Коды выхода

| Код   | Значение                                                                                                                                                                                                       |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`   | Успех                                                                                                                                                                                                          |
| `1`   | Ошибка выполнения (битый конфиг/app, запись файла)                                                                                                                                                             |
| `2`   | Ошибка использования: флаги, аргументы, команда                                                                                                                                                                |
| `3`   | Конфиг не найден, либо нет зависимости/конвертера/пакет-генератора; для `db:*` — нет настроек БД, драйвера, пакета или каталога миграций/сидов; для `queue:work` — нет `queue`, handler или `@angarika/sqlite` |
| `130` | Прерывание SIGINT; для `queue:work` — повторный сигнал во время drain                                                                                                                                          |

## `route:list`

Если в проекте есть каталог `app/`, источник — **сканер страниц**:
`app/**/page.tsx`, `page.ts`, `page.md`, мутации `create.ts`/`update.ts`/
`remove.ts` рядом со страницей. Файлы только читаются, пользовательский код не
исполняется. Таблица: `FILE / METHOD / ROUTE / SOURCE`.

```bash
angarika route:list
angarika route:list --json
angarika route:list --filter products
angarika route:list --verbose        # operationId, cache, tags
```

- `[id]` → `:id`, вложенные папки → сегменты пути;
- плоский `*.page.tsx` — `legacy`;
- `page.md` — обычная GET-страница каталога; `route`/`cache`/`tags` из текста
  markdown не читаются;
- `route`-экспорт перебивает конвенцию — `override`;
- операция (`operationId`) выводится из метода+пути, не из имени файла;
- дубль «путь + метод» валит `route:list` и `angarika build` с обоими файлами;
  это же ловит `page.md` + `page.tsx` в одном каталоге.

Проект с `src/app/` (Next-подобная конвенция) читается через
`@angarika/approuter`: таблица `KIND/METHOD/PATH/FILE`, `--json` добавляет
`kind`, `layouts`, `operationId`; `path` — канонический, `route` — алиас.

Без `app/` и `src/app/` источник — `app.routes()` (IR ядра), как раньше: путь, метод,
guards, описание, без `listen`.

Инварианты файловой конвенции и рантайм-IR —
[route-model.md](design/route-model.md).

```bash
angarika route:list --json
```

JSON единый по форме `routes[].method` + `routes[].path` (канонический
шаблон) + совместимый `routes[].route`. Дальше поля зависят от ветки:

- IR: `{ method, path, route, guards?, description? }`; guards опускаются,
  если пусты, description — если не задан;
- `app/`: `{ file, method, path, route, source, operationId, exports,
cache?, tags? }`.
- `src/app` (через `@angarika/approuter`): `{ kind, method, path, route, file,
layouts, operationId?, catchAll? }`; `catchAll` — `required`/`optional`;
  приоритет источников — `app/` → `src/app` → IR.

## `make:route` / `make:middleware`

```bash
angarika make:route "User Profile"           # src/routes/user-profile.ts
angarika make:route "Create User" --method POST
angarika make:middleware "Request Log"       # src/middleware/request-log.ts
angarika make:middleware auth --dir src/custom
```

- Имя санитизируется: `User Profile` → `user-profile`, идентификатор —
  `registerUserProfileRoute`/`requestLogMiddleware`; path traversal не выводит
  файл за пределы каталога.
- Каталог по умолчанию — `routesDir`/`middlewareDir` из конфига, иначе
  `src/routes`/`src/middleware` относительно каталога конфига. `--dir`
  переопределяет и разрешается от cwd.
- Существующий файл перезаписывается только с `--force`; без него — exit `1`.
- `--dry-run` печатает план и ничего не пишет.

## `doctor`

Проверки (id в `--json`):

| id           | Что проверяет                                                     |
| ------------ | ----------------------------------------------------------------- |
| `node`       | Node ≥ 24 и соответствие `engines.node` проекта                   |
| `tsconfig`   | `compilerOptions.strict: true` (JSONC парсится с комментариями)   |
| `app`        | app-модуль импортируется и отдаёт `routes()`                      |
| `listen`     | нет `listen(`/`serve(` на верхнем уровне app-модуля               |
| `packages`   | `@angarika/core` есть, версии согласованы, установленные подходят |
| `websocket`  | WS-роуты в IR ↔ `@angarika/websocket` в зависимостях              |
| `generators` | пакеты-генераторы в зависимостях и артефакты `generated/`         |

`fail` — код `1`, `warn` — код `0`. Проверку можно отключить:

```ts
export default defineConfig({
  app: './src/app.ts',
  doctor: { ignore: ['generators'] },
});
```

`route:list` и `doctor` никогда не импортируют server-модуль и не запускают
сервер: app-модуль обязан быть свободен от побочных эффектов запуска.

## `dev` / `build` / `start`

Команды находят ближайший `package.json` от cwd и запускают одноимённый script
через package manager проекта (pnpm/yarn/bun/npm по lock-файлу). Если script
не объявлен, используется fallback:

- `dev` → `node --watch src/server.ts` (или `src/app.ts`, или `main`);
- `build` → `node_modules/typescript/bin/tsc -p tsconfig.json`;
- `start` → `node <main>` или `node dist/server.js`.

`--dry-run` показывает итоговую команду и ничего не запускает. Fallback — не
замена script: если в проекте есть свой pipeline, объявите `dev`/`build`/
`start` в `package.json`.

### `dev --web`

```bash
angarika dev --web                    # backend + Vite из web/ параллельно
angarika dev --web --port 3001        # backend получит env PORT=3001
angarika dev --web --host 0.0.0.0     # backend получит env HOST=0.0.0.0
angarika dev --web --dry-run --json   # оба плана без запуска
```

- Без `--web` поведение прежнее: один backend-процесс (`script "dev"` проекта
  или fallback `node --watch`).
- С `--web` CLI требует `web/package.json` со script `dev` (его создаёт
  `angarika add render`). Нет каталога или script — exit `3` с
  подсказкой `angarika add render`.
- Web запускается через package manager проекта: `npm --prefix web run dev`,
  `pnpm --dir web run dev`, `yarn --cwd web run dev` (lock-файл в `web/`
  важнее корневого). Web-порт остаётся за Vite (`vite.config.ts`), CLI его не
  переопределяет.
- `--port`/`--host` пробрасываются backend-процессу через env `PORT`/`HOST`
  (и для script, и для fallback). Web env не трогается.
- Процессы живут параллельно. SIGINT/SIGTERM (Ctrl+C) прокидывается обоим,
  CLI дожидается завершения обоих и выходит с кодом `130`. Если один процесс
  завершился сам (упал или закончил), второй гасится вместе с деревом
  (`taskkill /T /F` на Windows, SIGTERM/SIGKILL process group на POSIX), а
  код возврата — код завершившегося процесса. Зомби не остаются.
- `--json` с `--web`: план `{ command: "dev", mode: "dry-run"|"run", backend,
web }`; в режиме запуска план пишется в stderr, stdout остаётся процессам.

## `new`

```bash
angarika new "My App"
angarika new "My App" --dir apps/my-app
```

CLI вызывает `createProject(name, target)` из `create-angarika`. Пакет —
**runtime-зависимость** CLI (`dependencies`), поэтому он резолвится и у
установленного из registry `@angarika/cli`, а не только в монорепе. Сначала
ищется версия в проекте пользователя (cwd), затем — в `node_modules` самого
CLI. `--dry-run` показывает план без создания файлов.

Шаблон: `src/app.ts` экспортирует приложение без запуска сервера,
`src/server.ts` вызывает `serve()` и делает graceful shutdown,
`angarika.config.ts` указывает app-модуль, `tsconfig.build.json` собирает
`dist/`, `src/app.test.ts` — минимальный тест. Скрипты:
`dev/build/start/typecheck/test/doctor`; `deploy-check` появляется после
`add pwa` и объединяет `doctor` с `pwa:check`.

## `add render`

```bash
angarika add render
angarika add render react          # форма 2.0–2.1, синоним
angarika add render --dry-run
angarika add render --force
angarika add render --json
```

Команда добавляет фронтенд в **существующий** backend-проект отдельным
npm-пакетом `web/` и не меняет `package.json` бэкенда: `react`/`react-dom` и
`@angarika/react` живут только в `web/package.json`. Vue-адаптер удалён в 2.2:
`add render vue` завершается exit `2` с объяснением.

Что создаётся:

```text
web/package.json      # @angarika/react + react + react-dom + vite (+ plugin)
web/vite.config.ts    # proxy /api → http://127.0.0.1:3000, rewrite префикса
web/index.html
web/tsconfig.json
web/README.md
web/src/main.tsx
web/src/App.tsx
web/src/api/client.ts # плейсхолдер клиента, уже с AbortSignal
```

Поведение:

- framework не выбирается: шаблон всегда React. `react` вторым аргументом
  принимается для совместимости; `vue` и неизвестное значение — exit `2`.
- `--dry-run` печатает план и ничего не пишет; `--json` отдаёт
  `{ command, target, dryRun, files }`.
- `--force` перезаписывает `web/` и удаляет legacy Vue-entry из проектов
  <=2.1 (`App.vue`, `main.ts`, `env.d.ts`); остальные файлы не удаляются.
- `--no-input`/`--yes` принимаются глобально; интерактивных вопросов нет.
- Вне проекта (нет `package.json` вверх от cwd) — exit `1`.
- Зависимости не устанавливаются: следующий шаг — `cd web && npm install && npm run dev`.

Подробности и SSR: [`frontend.md`](frontend.md).

## `add ui`

```bash
angarika add ui
angarika add ui --dry-run
angarika add ui --dry-run --json
angarika add ui --force
```

Добавляет в существующий `web/` (его создаёт `add render`) набор компонентов
в стиле shadcn: исходники копируются в проект и принадлежат ему. Никаких
дополнительных зависимостей: только `react`, который уже есть в `web/`;
стили — CSS-переменные, поведение — нативные HTML-элементы.

Что создаётся в `web/src/components/ui/`:

```text
ui.css        # токены (--ui-*), тёмная тема, классы компонентов
cn.ts         # склейка классов без clsx
button.tsx    # primary/secondary/outline/ghost/destructive, размеры sm/md/lg/icon
input.tsx     textarea.tsx  label.tsx
card.tsx      # Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter
badge.tsx     # default/secondary/outline/success/warning
alert.tsx     # info/success/warning/error + AlertTitle/AlertDescription
separator.tsx skeleton.tsx spinner.tsx
index.ts      # единый barrel
README.md
```

Поведение:

- требует `web/package.json`: без него exit `3` с подсказкой `angarika add render`;
- идемпотентность: файлы с тем же содержимым не перезаписываются
  (`ui already up to date`), изменённые вручную — exit `1` без `--force`;
- `--dry-run` печатает план (`would create|overwrite|unchanged`), `--json`
  отдаёт `{ command, target, dryRun, files }`;
- `--force` перезаписывает компоненты (обновление шаблона);
- `web/package.json` не меняется: зависимостей не добавляется.

Тема: токены в `ui.css`; тёмная — класс `.dark` или `[data-theme="dark"]` на
`<html>`. Подробности: [`ui.md`](ui.md).

## `add pwa`

```bash
angarika add pwa
angarika add pwa --dry-run
angarika add pwa --dry-run --json
angarika add pwa --force
```

Команда добавляет уровень А `@angarika/pwa` в существующий TypeScript-проект
Angarika. В отличие от `add render`, она меняет корневой `package.json`:
добавляет зависимость `@angarika/pwa@^<версия CLI>`, при необходимости
`tsx` в `devDependencies` и скрипт `pwa:check`.

Что создаётся:

```text
src/pwa.ts                 # registerPwa(app, options) + createPwaApp(); /pwa-register.js
scripts/pwa-check.ts       # контрактный smoke: manifest/sw/icons/offline
pwa/offline.html           # офлайн-страница «Нет сети» (можно заменить; --force вернёт дефолт)
pwa/icons/icon-192.png     # дефолтные иконки манифеста
pwa/icons/icon-512.png
```

и автоматически подключается в `src/app.ts`:

```ts
import { registerPwa } from './pwa.js';

registerPwa(app);

const handle = serve(app, ...);
```

Патчер работает через TypeScript compiler API и вставляет import после
shebang/директив/лицензионных комментариев, а вызов — после объявления именно
того `app`, который передан в `serve` или экспортирован по умолчанию. Если в
`app.ts` или его локальных (`./`, `../`) импортах уже объявлены `/offline`,
`/sw.js`, `/manifest.webmanifest` или `/pwa-register.js`, команда завершается
ошибкой до записи файлов: маршруты из подключённых модулей тоже видны. Если
локальный импорт не удалось разрешить в файл, команда продолжает работу с
`note: не удалось проверить локальные модули: …` — динамические регистрации
(`registerRoutes(app)`, цикл по массиву) статически не видны.

`pwa:check` не исполняет `src/app.ts`: опции `registerPwa(app, { routes, ... })`
разбираются статически через TypeScript AST. Если у маршрута с `force-cache`
префикс не входит в безопасные (`/offline`, `/icons`, `/pwa-register.js`),
smoke печатает `FAIL custom options` и подсказку. Если `typescript` в проекте
недоступен, статическая проверка опций пропускается с NOTE. Остальной контракт
(manifest/sw/icons/offline/`pwa-register.js`) проверяется на свежем
`createPwaApp()` с дефолтными опциями.

В свои HTML-страницы (например, в layout `render`) добавьте две строки:

```html
<link rel="manifest" href="/manifest.webmanifest" />
<script src="/pwa-register.js" defer></script>
```

`registerPwa` отдаёт `/pwa-register.js` — крошечный клиент, который вызывает
`navigator.serviceWorker.register('/sw.js')`; HTML-разметку произвольного
приложения CLI не переписывает.

Поведение:

- генерируемые файлы сравниваются побайтно: совпадающие — `unchanged`,
  отличающиеся без `--force` — ошибка exit `1` **до любой записи**; с
  `--force` перезаписываются. В `--dry-run` конфликт показывается как
  `action: "conflict"` / `conflict <path>` и план завершается exit `0`, ничего
  не меняя;
- `--force` также заменяет чужой `scripts["pwa:check"]` или
  `scripts["deploy-check"]`; без флага это конфликт;
- `@angarika/pwa` при необходимости переносится из `devDependencies` в
  `dependencies` без дубля; отсутствующий `tsx` добавляется в
  `devDependencies`;
- `src/app.ts` патчится консервативно: лексер игнорирует комментарии, строки,
  шаблоны и regex. Ищется реальный `const app = createApp(...)` и безопасная
  граница оператора: объявление `const|let|var … = (await) serve(app)` или
  самостоятельный `serve(app)`/`await serve(app)` после `{`/`}`/`;`, либо
  `export default app`. Brace-less `if`, многострочный arrow-body, object
  literal и другие неоднозначные контексты не патчатся — CLI печатает
  `manual` и оставляет подключение пользователю.
- Если `./pwa.js` уже импортирует и вызывает `registerPwa` — файл не
  меняется. `import type`, side-effect import или `registerPwa` из другого
  модуля не считаются нашим: value-import из `./pwa.js` добавляется (при
  конфликте имени — как `registerPwa as registerAngarikaPwaN`), дубли не
  создаются. Комментарии внутри import specifiers учитываются;
- `--dry-run` показывает `would create/overwrite/keep`, `conflict`,
  действия с `package.json`, `would modify src/app.ts` или `manual` и ничего
  не пишет; `--json` отдаёт `{ command, target, dryRun, files, package, app,
next }` (`package` содержит `changed`, `actions`, `conflicts`);
- повторный запуск идемпотентен: `pwa already configured`, байты файлов,
  `package.json` и `app.ts` не меняются;
- вне проекта без `package.json` — exit `1`.

После установки зависимостей:

```bash
npm install
npm run pwa:check
npm run deploy-check   # doctor + pwa:check; скрипт добавлен вместе с add pwa
```

`pwa:check` использует фактический app.ts, когда это безопасно, иначе
поднимает `createPwaApp()` in-process. Проверяются: MIME и
`cache-control` manifest/SW, `Service-Worker-Allowed`, `/pwa-register.js`,
иконки 192/512 как настоящие PNG, `/offline` как HTML с публичным
cache-control, наличие версии/offline/иконок в precache, `/api` + `/auth` в
network-only, безопасный дефолт без `force-cache` для `/`/`/docs`,
идемпотентность `registerPwa` и реальное подключение `registerPwa` в
`src/app.ts`. Браузерный E2E (установка SW, офлайн-навигация, trim-стресс,
обновление версии) остаётся отдельным уровнем приёмки; в `pwa:check` нет
Playwright, и наличие manifest-ссылки/скрипта в вашем HTML он не проверяет.
Поэтому зелёный smoke без HTML-сниппета не означает, что браузер уже
зарегистрировал SW.

Дефолты `src/pwa.ts` безопасные: `force-cache` только для собственных
`/offline`, `/icons`, `/pwa-register.js`; `/` и `/docs` — `no-store` (офлайн
навигация отдаст `/offline`, но содержимое не кэшируется, пока вы явно не
включите публичные маршруты с `mode: 'force-cache'`). network-only
дополнительно к `/api`,`/auth` — `/healthz`, `/sw.js`,
`/manifest.webmanifest`; precache — `/offline`, `/pwa-register.js` и обе
иконки. Свои публичные страницы добавляются через
`registerPwa(app, { routes: [...], shell: [...], networkOnly: [...] })` или
правкой констант; кэшируйте только публичные/неперсонализированные HTML,
персонализированные ответы должны иметь `no-store`/`private`. `startUrl`
по умолчанию `/`; если корня нет — передайте существующий `startUrl`.
Версия SW берётся из `package.json` `version`; меняйте её (или передайте
`version`) при изменении precached-контента.

Повторный вызов `registerPwa(app)` идемпотентен (WeakSet, первый вызов
побеждает), но подключается после ваших маршрутов; не переопределяйте
`/offline`, `/sw.js`, `/manifest.webmanifest`, `/pwa-register.js` и
`/icons/*` — дубликат маршрута ядро отвергает. Ассеты (`pwa/icons/*`,
`pwa/offline.html`) и `package.json` ищутся рядом с `src/pwa.ts`/`dist/pwa.js`,
с fallback от `process.cwd()`; при нестандартной эмиссии (например,
`dist/src/pwa.js`) запускайте сервер из корня проекта или поправьте пути.

## `generate:client|openapi|mcp`

Артефакты из того же IR, что показывает `route:list`: CLI загружает
app-модуль (без server), резолвит пакет-генератор из зависимостей проекта и
вызывает его чистую функцию. Генераторов нет в зависимостях CLI — они живут в
проекте.

```bash
angarika generate:client                 # src/generated/client/*.ts
angarika generate:openapi                # openapi.json
angarika generate:mcp                    # mcp-tools.json
angarika generate:openapi --out artifacts/api.json
angarika generate:client --check         # exit 1 при расхождении
angarika generate:openapi --json         # отчёт о файлах
angarika generate:mcp --dry-run          # план без записи
```

Пакеты по командам: `@angarika/client` (`generateClient`),
`@angarika/openapi` (`generateOpenApi`), `@angarika/mcp` (`generateTools`).
Резолв идёт `createRequire` от каталога конфига/cwd, как у пользовательских
зависимостей. Пакета нет — exit `3` с подсказкой `npm i -D <пакет>`. Ошибка
внутри генератора или конвертера схем — тоже exit `3` с текстом ошибки и
ссылкой на `route:list`.

Пути по умолчанию (от каталога конфига) и переопределения:

| Команда            | По умолчанию            | Конфиг                  | Флаг    |
| ------------------ | ----------------------- | ----------------------- | ------- |
| `generate:client`  | `src/generated/client/` | `generators.clientOut`  | `--out` |
| `generate:openapi` | `openapi.json`          | `generators.openapiOut` | `--out` |
| `generate:mcp`     | `mcp-tools.json`        | `generators.mcpOut`     | `--out` |

`--out` разрешается от cwd; значения конфига — от каталога конфига. OpenAPI
`info.title`/`info.version` берутся из `generators.openapi`, иначе из
`package.json` проекта (`name`/`version`), иначе `Angarika API`/`1.0.0`.

Схемы: генераторы получают `toJsonSchema`, по умолчанию — `zod.toJSONSchema`
(zod >= 4) из зависимостей проекта. Для других Standard Schema-валидаторов
задайте конвертер явно:

```ts
export default defineConfig({
  app: './src/app.ts',
  generators: {
    // любой конвертер Standard Schema → JSON Schema
    toJsonSchema: (schema) => myConvert(schema),
    mutations: false, // MCP: write-инструменты по умолчанию выключены
  },
});
```

Если в IR нет схем, конвертер не требуется.

`--check` перегенерирует всё в память и сравнивает с файлами на диске
(`unchanged`/`changed`/`missing`); любое расхождение — exit `1` — это CI-гейт
для «артефакты не устарели». `--json` отдаёт отчёт
`{ command, generator: { package, version }, out, mode, ok, files }`, где
`mode` — `write`/`check`/`dry-run`, а `status` — `created`/`updated`/
`unchanged`/`changed`/`missing`/`planned`. Генерация детерминирована: порядок
маршрутов — порядок регистрации, файлы клиента сортируются по имени, JSON —
отступ 2 и завершающий перевод строки.

## `db:migrate` / `db:status` / `db:rollback` / `db:seed`

```bash
angarika db:migrate
angarika db:migrate --dry-run
angarika db:status --json
angarika db:rollback --steps 2
angarika db:rollback --dry-run
angarika db:seed
```

Миграции — SQL-файлы `<id>.up.sql` / `<id>.down.sql`, сиды — `<name>.sql`.
Пакеты `@angarika/db` (раннер и порт) и `@angarika/sqlite`
(SQLite-драйвер) берутся из зависимостей проекта, как генераторы:

```bash
npm i @angarika/db @angarika/sqlite
```

Конфиг (`database` опционален; без него `db:*` завершится exit `3`):

```ts
export default defineConfig({
  app: './src/app.ts',
  database: {
    driver: 'sqlite', // единственный драйвер MVP
    filename: './data/app.sqlite', // относительно каталога конфига; можно :memory:
    migrations: 'migrations', // строка или массив каталогов
    seeds: 'seeds',
    // busyTimeoutMs: 5000,
  },
});
```

Env-фолбэк (конфиг важнее; относительные пути env — от cwd):

| Переменная                   | Что задаёт          |
| ---------------------------- | ------------------- |
| `ANGARIKA_DATABASE_DRIVER`   | `database.driver`   |
| `ANGARIKA_DATABASE_FILENAME` | `database.filename` |
| `ANGARIKA_MIGRATIONS_DIR`    | каталог миграций    |
| `ANGARIKA_SEEDS_DIR`         | каталог сидов       |

Поведение:

- **Строгий порядок**: `id` сравниваются лексикографически, порядок — как у
  файлов; используйте числовой префикс `001_`, `002_`. Применённые миграции
  обязаны быть префиксом списка файлов: применить «через одну» или удалить
  применённый файл нельзя (`MigrationOrderError`, exit `1`).
- **Checksum SHA-256** считается по `up` (CRLF и LF дают один хеш). Изменение
  применённого файла — `ChecksumMismatchError`, exit `1`: создайте новую
  миграцию, а не правьте старую.
- **Транзакция на миграцию**: SQL и запись в `_angarika_migrations`
  (`id`, `checksum`, `applied_at`, `execution_ms`) коммитятся вместе; падение
  SQL откатывает DDL и запись.
- **Идемпотентность**: повторный `db:migrate` ничего не пишет; уже применённое
  попадает в `skipped`.
- **`--dry-run`** проверяет историю, checksum и показывает план, ничего не
  записывая; `db:status` и `--dry-run` не создают файл БД (read-only).
- **`db:rollback`** требует `down` у каждой миграции в плане: план проверяется
  целиком до первого SQL, `--steps` больше применённых откатывает все.
- **Сиды** выполняются по порядку, каждый в своей транзакции, и не
  отслеживаются таблицей: идемпотентность (`INSERT OR IGNORE` и т.п.) — на
  стороне SQL.
- `--json` отдаёт отчёт `{ command, driver, filename, mode, ok, ... }`; ошибки
  в `--json` — JSON `{ error, code }` в stderr, как у остальных команд.
- Ошибки: нет `database`/`driver`/`filename`, неизвестный драйвер, нет пакета
  драйвера, нет каталога миграций/сидов — exit `3` с действием; ошибки файлов,
  checksum, порядка, SQL — exit `1`; неверный `--steps` — exit `2`.

Каталог файла БД создаётся при записи (`db:migrate`, `db:seed`,
`db:rollback`); `status`/`--dry-run` файл не создают.

## `queue:work`

Durable-воркер очереди из `@angarika/sqlite` (пакет — зависимость
проекта, CLI его не тянет). Конфиг:

```ts
export default defineConfig({
  app: './src/app.ts',
  queue: {
    driver: 'sqlite',
    filename: './data/queue.sqlite',
    handler: './src/queue-worker.ts',
    // необязательно (дефолты адаптера):
    // queue: 'default',
    // visibilityTimeoutMs: 300_000,
    // maxAttempts: 5,
    // pollIntervalMs: 100,
    // batchSize: 20,
    // drainTimeoutMs: 10_000,
  },
});
```

```ts
// src/queue-worker.ts — handler не должен запускать сервер
import type { QueueTask } from '@angarika/db';

export async function handle(task: QueueTask): Promise<void> {
  // ... бизнес-логика; throw → onError, задача уходит в retry/DLQ
}
```

Модуль-обработчик ищется в `queue.handler` от каталога конфига и может
экспортировать `handle(task)`, `worker` или `default` (функцию либо объект с
методом `handle`).

```bash
angarika queue:work                      # до SIGINT/SIGTERM
angarika queue:work --once               # забрать доступные задачи и выйти
angarika queue:work --once --queue critical --json
angarika queue:work --dry-run            # проверить конфиг/пакеты, не открывая БД
```

- **worker id** уникален (`host-pid-random`) и попадает в события/логи.
- Логи start/task/error/stop — в stderr; `--json` — JSON lines в stdout
  (`event: start|task|done|error|stop`), потоки не смешиваются. В JSON-режиме
  человеческих логов нет; ошибки конфига/зависимостей — `{ error, code }` в
  stderr, как у остальных команд.
- **Сигналы**: первый SIGINT/SIGTERM → `queue.close()` (drain in-flight),
  CLI дожидается `consume` и выходит **0 только после close**; повторный
  сигнал — немедленный **exit 130**. Ошибки handler-а уходят в `onError`
  (error-событие), процесс не падает.
- Ошибки конфига/зависимостей (нет `queue`, неверный driver/filename,
  нет handler-модуля/экспорта, нет `@angarika/sqlite`) — **exit 3** с
  действием; неверный `--queue` — exit 2; ошибки открытия/закрытия БД — 1.
- `--once` закрывает очередь, когда `queued === 0 && reserved === 0`.
  Отложенные (`delayMs`) и retry-задачи считаются непустой очередью: воркер
  дождётся их видимости. Для cron/расписаний используйте внешний scheduler.
- `--queue <name>` переопределяет `queue.queue` из конфига.
- Systemd-unit и требования к `TimeoutStopSec` — в
  [`queue-sqlite.md`](queue-sqlite.md#worker-через-cli).

## `pages:build`

```bash
angarika pages:build
angarika pages:build --root app --build-dir .angarika/pages
angarika pages:build --root src/app
```

Собирает `.ts`/`.tsx` из `app/` (или `src/app/`, если `app/` нет) в зеркальные
`.js` (esbuild) и `page.md` в
модули `{ html, title? }` (`marked`), плюс `manifest.json` (версия, `kind`,
`file`, SHA-256 файлов, общий hash). `kind` — `page`/`layout`/`markdown`/
`module`; `file` — исходник относительно корня, `output` — собранный файл
относительно buildDir. `layout.tsx` компилируется рядом с `page.js`, а
конфликт `page.md` + `page.tsx` в одном каталоге валит сборку с обоими путями.

Модуль сборки берётся из `@angarika/render/build-pages` в `node_modules`
проекта — CLI не тянет React, esbuild или marked. Если esbuild не установлен, а
TSX-страницы есть, команда завершается ошибкой с инструкцией
`npm i -D esbuild`; markdown-only проект собирается без esbuild. `angarika
build` выполняет этот шаг автоматически, когда `@angarika/render`
объявлен в проекте.

## Публичный API

```ts
import { defineCommand, CommandRegistry, contractVersion } from '@angarika/cli';

const hello = defineCommand({
  name: 'hello',
  description: 'Поздороваться',
  run: (context) => {
    context.io.out('hello');
    return 0;
  },
});

const registry = new CommandRegistry().register(hello);
```

`contractVersion = 1` фиксирует форму `defineCommand`, `defineConfig`, типов
`Command`/`CommandContext`/`OptionSpec`/`ArgSpec`, `CommandRegistry` и кодов
выхода. `CommandContext` расширен полем `env` (настройки БД из окружения), а
`AngarikaConfig` — полем `database`; это расширение контракт не ломает.
Изменение сигнатур — ломает.

## Ограничения MVP

- `generate:*` требуют пакет-генератор в зависимостях проекта и конвертер
  схем для маршрутов со схемами (zod или `generators.toJsonSchema`); CLI не
  устанавливает их сам и не подставляет схемы в обход валидатора.
- `add render` только пишет `web/` и не ставит зависимости и не создаёт
  workspace: следующий шаг — `cd web && npm install`.
- `add pwa` ставит маршруты уровня А, `pwa:check` и `deploy-check`, но не ставит зависимости
  и не запускает проверку автоматически: следующий шаг — `npm install &&
npm run pwa:check`. Офлайн-очередь уровня Б в рецепт не входит.
- Запрет top-level `listen`/`serve` — эвристика по исходнику (комментарии,
  строки и глубина скобок учитываются); вызов внутри функции или `if` на
  верхнем уровне не блокируется.
- `--no-input`/`--yes` принимаются парсером и прокидываются в контекст, но
  интерактивных сценариев в MVP нет: команды не задают вопросов.
- `db:*` поддерживают только драйвер `sqlite` (`@angarika/sqlite`).
  Checksum покрывает `up`: изменение `down` не отслеживается. Сиды не
  записываются в таблицу истории — повторный `db:seed` выполнит их снова.
  Отдельного `--to <id>` и автосоздания миграций нет.

Дополнительно: override сохраняет `PUT`/`HEAD`/`OPTIONS` как есть;
мутация без `page.tsx` даёт API-only роут (`app/webhooks/create.ts` →
`POST /webhooks`); `route`-экспорт страницы задаёт путь и её мутациям.
Полные правила: [route-conventions.md](./route-conventions.md).
`pages:build --watch` — пересборка при изменениях `.ts`/`.tsx`/`.md` в выбранном
`root` (`app/` или `src/app/`);
JSON lines `{event:'build'|'error'}`; остановка по SIGINT/SIGTERM.

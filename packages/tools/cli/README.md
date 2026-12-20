# @angarika/cli

Command-line tooling for Angarika projects: inspect the IR, scaffold routes and
middleware, add a frontend or PWA, generate artifacts from the IR, diagnose the
project, and delegate `dev`/`build`/`start` to the project's own scripts.

Public contract: `contractVersion = 1`.

## Install

```bash
npm i -D @angarika/cli
npx angarika help
```

## Config

```ts
// angarika.config.ts
import { defineConfig } from '@angarika/cli';

export default defineConfig({ app: './src/app.ts' });
```

```ts
// src/app.ts — creates the app, never starts it
import { createApp } from '@angarika/core';

export const app = createApp().get('/health', () => ({ ok: true }));
```

Discovery order: `--config` → `ANGARIKA_CONFIG` → `angarika.config.{ts,mjs,js}`
walking up from cwd → `package.json` field `angarika` (object or path to a
config module). Without a config, commands that need one exit with code `3`.

## Commands

| Command               | What it does                                                      |
| --------------------- | ----------------------------------------------------------------- |
| `help`                | Help for the CLI or for one command                               |
| `about`               | Version, contract version, Node/platform                          |
| `route:list`          | App IR as a table or JSON — imports the app module, never `serve` |
| `make:route`          | Create `src/routes/<name>.ts` from a template                     |
| `make:middleware`     | Create `src/middleware/<name>.ts` from a template                 |
| `doctor`              | Node/engines, strict TS, app loading, versions, WS, generators    |
| `add render`          | Add a React/Vue frontend as a separate `web/` package             |
| `add pwa`             | Add manifest/SW/offline routes, icons and a `pwa:check` smoke     |
| `new`                 | Delegate project scaffolding to `create-angarika`                 |
| `dev`/`build`/`start` | Run the project's scripts, with safe fallbacks                    |
| `dev --web`           | Run backend and `web/` (Vite) in parallel, shared signals         |
| `generate:client`     | Typed client from IR via `@angarika/client`                       |
| `generate:openapi`    | OpenAPI 3.1 from IR via `@angarika/openapi`                       |
| `generate:mcp`        | MCP tools from IR via `@angarika/mcp`                             |
| `db:*`                | SQLite migrations/status/rollback/seeds from the IR contract      |
| `queue:work`          | Worker for the durable `@angarika/sqlite` queue                   |

`add pwa` генерирует `registerPwa(app)` и подключает его в `src/app.ts`;
повторный вызов на том же `app` игнорируется (first-wins), параметры первого
вызова сохраняются. После установки зависимостей: `npm run pwa:check`.
Шаблоны и данные рецепта живут в `@angarika/pwa/cli`, а CLI применяет их через
TypeScript AST: import ставится после shebang/директив/комментариев, вызов —
после объявления именно того `app`, который передан в `serve` или экспортирован
по умолчанию. Существующие маршруты `/offline`, `/sw.js` и другие маршруты
PWA — ошибка до записи файлов.

Generators are resolved from the project's dependencies; routes with schemas
need `zod >= 4` (or `generators.toJsonSchema` in the config). `--out` overrides
the target path, `--check` regenerates in memory and exits `1` on drift,
`--dry-run`/`--json` show the plan or a machine report.

## Global flags

`--config <path>`, `--json`, `--no-input`, `--yes`, `--dry-run`, `--force`,
`--no-color`, `--help`, `--version`. Data goes to stdout; logs and errors go to
stderr. `NO_COLOR` disables ANSI colors.

Exit codes: `0` success, `1` runtime error / `--check` drift, `2` usage error,
`3` missing config or project dependency (generator package, schema converter),
`130` SIGINT.

## Example

```bash
npx angarika route:list
npx angarika route:list --json
npx angarika make:route "User Profile" --method POST
npx angarika generate:openapi --out openapi.json
npx angarika generate:client --check
npx angarika dev --web
npx angarika queue:work --once
npx angarika doctor
npx angarika dev --dry-run
```

## Public API

`defineCommand`, `defineConfig`, `Command`, `CommandContext`, `OptionSpec`,
`ArgSpec`, `CommandRegistry`, `contractVersion`, `ExitCode`, `runCli`.

Full documentation: [docs/cli.md](../../../docs/cli.md) · Website:
https://angarika.ru

MIT © Angarika contributors

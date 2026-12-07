# @angarika/cli

Command-line tooling for Angarika projects: inspect the IR, scaffold routes and
middleware, diagnose the project, and delegate `dev`/`build`/`start` to the
project's own scripts.

Zero runtime dependencies. Public contract: `contractVersion = 1`.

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
| `new`                 | Delegate project scaffolding to `create-angarika`                 |
| `dev`/`build`/`start` | Run the project's scripts, with safe fallbacks                    |

`generate:*` commands are registered as planned for a next release.

## Global flags

`--config <path>`, `--json`, `--no-input`, `--yes`, `--dry-run`, `--force`,
`--no-color`, `--help`, `--version`. Data goes to stdout; logs and errors go to
stderr. `NO_COLOR` disables ANSI colors.

Exit codes: `0` success, `1` runtime error, `2` usage error, `3` config not
found, `130` SIGINT.

## Example

```bash
npx angarika route:list
npx angarika route:list --json
npx angarika make:route "User Profile" --method POST
npx angarika doctor
npx angarika dev --dry-run
```

## Public API

`defineCommand`, `defineConfig`, `Command`, `CommandContext`, `OptionSpec`,
`ArgSpec`, `CommandRegistry`, `contractVersion`, `ExitCode`, `runCli`.

Full documentation: [docs/cli.md](../../../docs/cli.md) · Website:
https://angarika.ru

MIT © Angarika contributors

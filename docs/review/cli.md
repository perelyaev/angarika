# Ревью: @angarika/cli

- **Версия:** 1.5.0
- **Каталог:** `packages/tools/cli`
- **Пакет опубликован:** да, npm `latest`

## 1. Назначение

angarika: help/about/new/dev/start/build/route:list/make/add render/generate/db/doctor; discovery, plugin API, zero runtime deps except create-angarika.

## 2. Публичный API

- `defineCommand`
- `defineConfig`
- `CommandRegistry`
- `CommandContext`
- `contractVersion`

## 3. Зависимости и границы

- Runtime: create-angarika (scaffold); без react/vue
- Package dependencies: create-angarika
- Peer: нет

## 4. Что смотреть в коде

- Discovery и app factory без server/listen
- Exit codes 0/1/2/3/130
- add render не мутирует backend package.json
- generate --check детерминизм
- dev --web signal/kill-tree
- db:* транзакции/ошибки
- plugin contract 1

## 5. Риски и известные ограничения

- Загрузка пользовательского кода (side effects)
- Windows signals/spawn
- Версия CLI vs framework/generators
- Запись файлов вне project root

## 6. Файлы в ревью

Исходники (32):

- `src/bin.ts`
- `src/commands/about.ts`
- `src/commands/add.ts`
- `src/commands/db.ts`
- `src/commands/doctor.ts`
- `src/commands/generate.ts`
- `src/commands/help.ts`
- `src/commands/make.ts`
- `src/commands/new.ts`
- `src/commands/route-list.ts`
- `src/commands/scripts.ts`
- `src/commands/shared.ts`
- `src/config.ts`
- `src/contract.ts`
- `src/database.ts`
- `src/errors.ts`
- `src/generators.ts`
- `src/globals.ts`
- `src/index.ts`
- `src/io.ts`
- `src/manifest.ts`
- `src/packages.ts`
- `src/parser.ts`
- `src/project.ts`
- `src/registry.ts`
- `src/run.ts`
- `src/scan.ts`
- `src/templates.ts`
- `src/types.ts`
- `src/util.ts`
- `src/version.ts`
- `src/web.ts`

Тесты (18):

- `test/add.test.ts`
- `test/db.e2e.test.ts`
- `test/db.test.ts`
- `test/dev-web.e2e.test.ts`
- `test/dev-web.test.ts`
- `test/discovery.test.ts`
- `test/doctor.test.ts`
- `test/e2e.test.ts`
- `test/exit-codes.test.ts`
- `test/generate.e2e.test.ts`
- `test/generate.test.ts`
- `test/make.test.ts`
- `test/new.test.ts`
- `test/parser.test.ts`
- `test/registry.test.ts`
- `test/route-list.test.ts`
- `test/scan.test.ts`
- `test/scripts.test.ts`

## 7. Как проверить

```bash
pnpm --filter @angarika/cli build
pnpm --filter @angarika/cli typecheck
pnpm --filter @angarika/cli test
```

## 8. Чек-лист ревьюера

- [ ] Публичный API соответствует README и semver 1.x
- [ ] Нет `node:*` там, где пакет должен быть runtime-neutral
- [ ] Ошибки и границы (пустые входы, лимиты, таймауты) покрыты тестами
- [ ] Нет секретов/сырых путей в логах и метриках
- [ ] Документация и примеры не расходятся с кодом
- [ ] Нет скрытых breaking-изменений относительно 1.5.0

## 9. Вердикт

`pending` — заполняется ревьюером: approve / changes requested / block, с ссылками на строки.

# Независимые версии пакетов

Пакеты `@angarika/*` версионируются **отдельно** через
[changesets](https://github.com/changesets/changesets). Глобальный
`node scripts/release.mjs 3.x` остаётся только для аварийного/мета-релиза.

## Изменение

```powershell
pnpm changeset
```

Выбери пакеты и тип (`patch`/`minor`/`major`), опиши изменение. Получится файл
`.changeset/<slug>.md`:

```md
---
'@angarika/render': minor
---

Streaming SSR через `createPageHandler({ streaming: true })`.
```

Коммить его вместе с кодом. PR проверяет `pnpm changeset:status`.

## Чек-лист перед PR

`pnpm verify` на CI гоняется и на ubuntu, и на windows; красный `main`
блокирует релиз всем. Перед push пройди по пунктам — каждый из них уже
ронял main.

1. **Новый публичный подпуть** (`exports["./x"]`): добавить категорию в
   `docs/adr/0009-api-naming.md` (§5) и в allowlist
   `scripts/check-naming.mjs`; имя — `lower-kebab-case`. Иначе
   `check:naming` падает у всех коммитов.
2. **Публичный API изменился** (новые экспорты/типы, новый внутренний
   модуль в `dist`): `node scripts/check-public-api.mjs --update`,
   `node scripts/api-reference.mjs --update`, `pnpm llms`. Golden хеширует
   все `.d.ts` пакета, включая внутренние модули.
3. **Форматирование**: `pnpm exec prettier --check .` (или `--write` по
   изменённым файлам). `format:check` в `verify` валит main даже из-за одного
   нового теста.
4. **Версии**: `VERSION` ядра и корневой `package.json` синхронизирует
   `changeset version` через `scripts/sync-version.mjs` — руками не правь.
   Тот же шаг пересобирает ядро и обновляет `public-api.golden`, потому что
   литерал `VERSION` входит в `.d.ts`. Релиз мимо changesets —
   `pnpm review:release --version X.Y.Z`.
5. **Docs**: `pnpm check:llms`, `pnpm check:links`; изменения в `docs/`
   проходят `prettier` наравне с кодом.
6. **Admin/console**: сверься с `docs/design/admin-refactor-plan.md` —
   публичный фасад `Admin` не меняется, поведение фиксируют контрактные
   тесты.
7. **Полный прогон**: `pnpm verify` локально до push. Флейки на windows
   (`sqlite` queue/storage таймауты) — повтори прогон, не «чини» тесты
   ослаблением.

Для `angarika.ru`: зависимости, пути Admin API (`basePath`) и nginx
обновляются одним PR, проверка — `pnpm --filter docs-site test` +
`pnpm --filter docs-site e2e` (реальный браузер).

## Версии и публикация

1. После merge в `main` workflow `Release packages` создаёт PR
   `chore: version packages`:
   - `changeset version` поднимает версии только затронутых пакетов;
   - обновляет их `CHANGELOG.md` и внутренние зависимости.
2. Merge этого PR — workflow публикует **только изменённые** пакеты через
   `changeset publish` по OIDC (Trusted Publisher уже настроен на все 27
   пакетов).
3. Теги вида `@angarika/render@3.35.0` создаёт changesets; глобальный
   `v3.35.0` для независимых релизов не нужен.

## Зависимости

Внутренние зависимости объявляются как `workspace:^`; при публикации pnpm
подставляет реальный диапазон. Если пакет ещё не переведён на
`workspace:^`, changesets обновит диапазон, только когда новая версия выходит
за пределы текущего `^`.

## Docs-site

`angarika.ru` обновляет `@angarika/core`/`@angarika/render` отдельным PR
`pnpm update` и деплоится как обычно.

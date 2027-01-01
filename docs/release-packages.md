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

1. Сессия/автор добавляет changeset к своему пакету и мержит обычный PR.
   **Не нужно ждать окончания других сессий и не нужно публиковать вручную.**
2. После merge в `main` workflow `Publish` создаёт/обновляет PR
   `chore: version packages`:
   - `changeset version` поднимает версии только затронутых пакетов;
   - обновляет их `CHANGELOG.md` и внутренние зависимости.
3. Workflow сразу включает auto-merge для Version Packages PR, ждёт merge
   (до 10 минут) и в том же job пересобирает `main` и запускает
   `changeset publish`. Публикуются **только изменённые** пакеты через
   OIDC (Trusted Publisher уже настроен на все 27 пакетов). Публикация в
   том же job нужна потому, что push/merge от `GITHUB_TOKEN` не запускает
   новый workflow.
4. Теги вида `@angarika/render@3.35.0` создаёт changesets; глобальный
   `v3.35.0` для независимых релизов не нужен.

### Параллельные сессии

- Одна сессия = один или несколько связанных PR пакетов. Она отвечает за код,
  тесты и changeset; после merge пакета CI сам версионирует и публикует его.
- Если пакет готов и смержен, он не ждёт, пока другая сессия закончит другой
  пакет. Changesets и `publish-packages.mjs` публикуют только реально
  изменённые/неопубликованные версии; уже опубликованные пропускаются.
- Единственное допустимое ожидание — реальная зависимость пакетов: если
  пакету B нужен новый `@angarika/core`, changesets обновит зависимость и
  `PUBLISH_ORDER` опубликует core раньше. Это не ожидание «конца сессии».
- Публикация выполняется из `main` после merge; незакоммиченные ветки и
  локальные изменения не публикуются.

### Требования к настройкам GitHub

- В `Settings → General` должен быть включён **Allow auto-merge**.
- Если branch protection требует обязательные status checks на PR
  `changeset-release/main`, PR, созданный `GITHUB_TOKEN`, может не получить
  CI-прогон. В этом случае нужен GitHub App/PAT-токен с правом создавать PR
  или отдельная policy для release-ветки; до настройки workflow ждёт 10 минут,
  оставляет предупреждение, и PR можно смержить вручную — тогда publish
  запустится обычным push в `main`.
- `concurrency: release-packages` остаётся: одновременные публикации
  сериализуются, но это очередь самого publish-job, а не ожидание сессий.

## Зависимости

Внутренние зависимости объявляются как `workspace:^`; при публикации pnpm
подставляет реальный диапазон. Если пакет ещё не переведён на
`workspace:^`, changesets обновит диапазон, только когда новая версия выходит
за пределы текущего `^`.

## Docs-site

`angarika.ru` обновляет `@angarika/core`/`@angarika/render` отдельным PR
`pnpm update` и деплоится как обычно.

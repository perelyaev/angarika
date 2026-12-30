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

# Релиз 3.2.0: чек-лист

Подготовка выполнена: версии подняты, CHANGELOG зафиксирован, тесты зелёные,
коммит `chore(release): v3.2.0` в `main`. Осталось выпустить пакеты и тег.

## Статус: выпущено

- Опубликовано через GitHub Actions (`Publish`, run 51592123761) с provenance:
  22/22 пакета, `latest = 3.2.0`.
- Тег `v3.2.0` → `98c76ad`; GitHub Release создан.
- `llms.txt` перегенерирован коммитом `98c76ad` (первый запуск Publish падал на `--check`).
- Smoke: `@angarika/core@3.2.0` + `@angarika/admin@3.2.0` устанавливаются, `create-angarika@latest` скаффолдит проект.
- `NPM_TOKEN` хранится в GitHub Secrets; старый токен отозван.

## Что уже сделано

- `node scripts/release.mjs 3.2.0 --prepare` — bump всех 22 пакетов и корня,
  `peerDependencies` на `^3.2.0`, `VERSION` в `@angarika/core`,
  `scripts/public-api.golden.json`, CHANGELOG, коммит.
- `pnpm verify` после bump — зелёный (292 теста, 23 файла, tarball-smoke 16/16).
- Проверено: в registry **нет** ни одного `@angarika/*@3.2.0` — публикация
  пойдёт с нуля, `latest` сейчас `3.1.0`.
- Тег `v3.2.0` **не создан** намеренно: скрипт ставит его только после того,
  как все пакеты реально уехали в registry.

## Что вошло в 3.2.0

feat:

- `admin` — 2FA (TOTP RFC 6238, резервные коды, челлендж `POST /api/session/mfa`,
  схема v3), медиатека (`kind: 'media'`), поле блока `kind: 'media'`,
  пользователи и роли owner/editor/viewer (схема v4), read-only панели,
  `assertCommandWiring`, аудит входа/выхода/2FA/выгрузки, минимум пароля 10,
  защита от replay TOTP (схема v5), атомарные миграции, capability только для
  владельца, лимит входа по паре «IP + логин»;
- `console` — экран 2FA, панель медиатеки, панель пользователей, вход по
  логину, выбор изображения в секциях, read-only режим, «Страница целиком»,
  база API из URL бандла (работает на `/admin/`).

fix: `core` — `ctx.redirect` разрешает абсолютные URL только для http(s);
`ui` — `FormControl` уважает явный `aria-invalid`; CI/publish — actions по SHA.

## Порядок выпуска

1. GitHub Release для `cec7dca` (или текущего `main`), тег `v3.2.0` — создать
   **через Publish workflow**, чтобы был provenance:
   `.github/workflows/publish.yml` запускается на `release: published` и
   `workflow_dispatch`. Нужен один из вариантов:
   - Trusted Publisher для npm (рекомендуется, токен не хранится), или
   - секрет `NPM_TOKEN` в настройках репозитория.
2. Дождаться зелёного Publish: он публикует 22 пакета в порядке
   `core → settings → db → testing → mail → sqlite → admin → console → blocks →
node → auth → openapi → mcp → hub → websocket → client → react → pwa →
render → ui → create-angarika → @angarika/cli`.
3. Проверить:
   ```bash
   npm view @angarika/core dist-tags        # latest = 3.2.0
   npm view @angarika/admin dist-tags
   npm view create-angarika dist-tags
   npm view @angarika/admin@3.2.0 dist.integrity
   ```
4. Smoke-установка в чистом каталоге:
   ```bash
   mkdir /tmp/angarika-smoke && cd /tmp/angarika-smoke
   npm init -y
   npm i @angarika/core@3.2.0 @angarika/admin@3.2.0 @angarika/console@3.2.0
   node -e "import('@angarika/core').then(m => console.log(m.VERSION))"   # 3.2.0
   npx create-angarika@latest my-api --yes && cd my-api && npm i && npm test
   ```
5. Проверить SBOM/provenance в GitHub Release (attestations) и что
   `docs/api-reference.generated*.md` в теге совпадают с опубликованным API.

## Если что-то пошло не так

- Частичная публикация: `release.mjs --publish` пропускает уже опубликованные
  версии, поэтому повторный запуск Publish безопасен.
- Откат версии в registry невозможен — при ошибке в 3.2.0 выпускается 3.2.1.
- Если параллельная линия успела добавить коммиты после `cec7dca`, они в
  3.2.0 не попадут; их нужно будет выпускать отдельным патчем.

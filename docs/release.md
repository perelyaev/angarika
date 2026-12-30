# Релиз и scaffold

Пакеты версионируются независимо через changesets — см.
[release-packages.md](release-packages.md). Разделы ниже описывают
устаревший lockstep-релиз всей монорепы.

> Текущий снимок подготовлен к **3.0.0**: удалены deprecated-алиасы и
> legacy-флаг `fast`. Пакеты публикуются только вместе; гайд для
> пользователей — [migration-3.0.md](migration-3.0.md). Шаблоны
> `create-angarika` и веб-шаблоны CLI ссылаются на `^3.0.0`.

## Релиз монорепы

```bash
node scripts/release.mjs patch        # dry-run: план + changelog
node scripts/release.mjs minor
node scripts/release.mjs 0.2.0
node scripts/release.mjs minor --prepare   # bump + build + golden + changelog + commit, без публикации
node scripts/release.mjs minor --publish   # реально: bump + changelog + npm publish
```

- **Единый источник версии** — `package.json` в корне; все пакеты получают ту
  же версию (синхронные версии, см. api.md). `VERSION` в ядре синхронизируется
  там же — его читает MCP `serverInfo`.
- **Changelog** — из conventional commits с последнего тега (`git describe
--tags`); группы `feat/fix/perf/docs/test/bench/...`, хеши и scope.
- **Порядок публикации** — ядро → надстройщики:
  `core → db → testing → mail → sqlite → node → auth → openapi → mcp →
hub → websocket → client → react → render → ui →
create-angarika → cli` (весь `PUBLISH_ORDER`). Адаптер React едет сразу после
  генератора: он зависит от его контракта (`AbortSignal` в `init`).
  `@angarika/render` идёт после него: его runtime зависит только от `core`,
  а React — peer-зависимость. `@angarika/ui` идёт после `render`: у него
  только React peer и нет зависимостей от других пакетов.
  `@angarika/sqlite` едет после `@angarika/db`:
  он реализует его контракты. У `@angarika/db` нет runtime-зависимостей;
  `@angarika/core` — только необязательный peer для подпути `./feature`.
- **По умолчанию dry-run**: без `--publish`/`--prepare` ничего не пишется.
  `--prepare` делает bump/build/golden/changelog/commit, `--publish` —
  то же и сразу публикует; вместе они запрещены.
- **Bump, сборка и коммит — до публикации; тег — после**. Перед коммитом
  пересобираются `dist`, чтобы `VERSION` в публикуемых пакетах не отставал от
  манифестов. Там же обновляются `public-api.golden.json` и
  `api-reference.generated.md`: `VERSION` входит в `.d.ts`, и без этого CI
  падал бы уже после тега.
- `--skip-tests` — осознанный выход (тесты уже прогнаны вручную); **в CI не
  использовать**: это последнее место, где тесты можно случайно обойти.
- **2FA**: серия пакетов из `PUBLISH_ORDER` может не влезть в TTL одного OTP. Передайте
  код через `NPM_OTP=123456 node scripts/release.mjs 0.1.0 --publish` —
  скрипт добавит `--otp` к каждой публикации. Повторный запуск безопасен с
  `--allow-published`: уже опубликованная версия пропускается.
- **Пост-проверка публикации**: после каждого `pnpm publish` скрипт поллит
  registry до появления версии и сверяет `dist.integrity` с SHA-512
  скачанного tarball (`waitForPublished`). Только после подтверждения всех
  пакетов ставится тег. Таймаут — `RELEASE_VERIFY_TIMEOUT_MS` (600 000 мс),
  интервал — `RELEASE_VERIFY_INTERVAL_MS` (2 000 мс).
- **Сетевые сбои**: проверки `isPublished`/tarball идут с backoff (5 попыток).
  Если прогон всё же упал — повторите команду с `--allow-published`; уже
  опубликованные пакеты пропускаются, тег не создаётся до полного успеха.

### Runbook: пакет завис в staged

1. Дождитесь репликации registry 2–5 минут.
2. Проверьте `npm view <package> versions --json` / `https://registry.npmjs.org/<encoded-name>`.
3. Если версия есть — запустите релиз снова: она будет пропущена.
4. Если `PUT` отвечает `409 Cannot publish over previously staged version` —
   подождите ещё; staged-запись финализируется не мгновенно. Повторный
   `pnpm --filter <package> publish --access public --no-git-checks` после
   репликации либо пропустит версию, либо опубликует остаток.
5. Тег создавайте только после того, как все пакеты из `PUBLISH_ORDER` показывают нужную
   версию; иначе тег будет указывать на неполный релиз.

### Публикация из CI (provenance)

Для supply-chain предпочтителен релиз из GitHub Actions, а не с локальной
машины: npm тогда прикладывает provenance-attestation к каждому tarball.

0. Подготовьте релизный коммит: `node scripts/release.mjs 3.1.0 --prepare`
   (версии, `VERSION`, golden, CHANGELOG) и запушьте его с тегом `v3.1.0`.
1. В настройках пакета на npmjs.com добавьте **Trusted Publisher**:
   GitHub, репозиторий `perelyaev/angarika`, workflow `publish.yml`.
   Сделайте это для **всех** пакетов `PUBLISH_ORDER`; workflow публикует
   только по OIDC и не использует долгоживущий `NPM_TOKEN`.
2. Создайте GitHub Release для этого тега (или запустите workflow `Publish`
   вручную на теге).
   Он ставит зависимости, прогоняет `pnpm verify` и вызывает
   `scripts/publish-ci.mjs`.
3. Скрипт идёт по `PUBLISH_ORDER`, пропускает уже опубликованные версии,
   публикует остальные с `--provenance` и ждёт подтверждения tarball в
   registry. Версия берётся из корневого `package.json`.

Workflow также собирает **CycloneDX SBOM** (`pnpm sbom:generate`) по каждому
workspace-пакету (`sbom/*.cdx.json`, включая зависимости на `@angarika/*`) и
прикладывает каталог артефактом к запуску; локально `sbom/` не коммитится.

Локальный `release.mjs --publish` остаётся запасным путём; не запускайте его
параллельно с workflow — `concurrency` в workflow сериализует только CI-запуски.

### Токен npm: где взять

Публикация идёт от аккаунта, у которого есть права на `@angarika/*` и
`create-angarika`.

- **Создать/обновить:** [npmjs.com → Access Tokens](https://www.npmjs.com/settings/~/tokens).
  Нужен _Granular Access Token_ с **Read and write** на `@angarika/*` и
  `create-angarika`; для серии из 27 пакетов включите bypass 2FA, иначе
  каждый `publish` потребует OTP.
- **Хранить:** в `~/.npmrc` строкой
  `//registry.npmjs.org/:_authToken=…` (файл вне git). В этом workspace токен
  также лежит в `.env` рядом с монорепой, переменная `NPM`; `.env` не
  коммитится. Перед релизом значение подставляется в `~/.npmrc`, после —
  возвращается исходное.
- **Проверить:** `npm whoami` должен вернуть владельца токена.
- **Важно для pnpm:** auth из **проектного** `.npmrc` игнорируется, и pnpm не
  раскрывает `${VAR}` в учётных данных из него (защита от утечки). Токен
  должен быть в пользовательском `~/.npmrc`.
- **2FA:** `NPM_OTP=123456 node scripts/release.mjs 3.0.0 --publish` — код
  подставляется в каждую публикацию серии.
- Токен не коммитить, не печатать в логи и не прикладывать к issue.

## Публичная граница пакетов

У каждого публикуемого пакета есть `exports`: библиотечные пакеты отдают `.`
(`types`, `import`, при наличии — `default`) из `dist/`, а `create-angarika`
как bin-only пакет — только `./package.json`. Корневой `main`/`types`
сохранены для старых резолверов; импортировать внутренние файлы в обход
`exports` нельзя.

`pnpm check:packages` после сборки проверяет, что карта есть, корневой вход
совпадает с `main`/`types`, а все пути из `exports` существуют внутри пакета.

`pnpm check:public-api` сверяет runtime-экспорты и type-only имена каждого
подпути с golden `scripts/public-api.golden.json`: новый или удалённый экспорт
виден в diff и требует осознанного обновления (`--update`). Входы
контракт-сьютов, которые нельзя импортировать вне тест-раннера, снимаются
статически из `.d.ts` без `type`-экспортов. Дополнительно golden хранит
SHA-256 отпечаток всех `.d.ts` каждого пакета (нормализованные переводы строк,
без `sourceMappingURL`): изменение сигнатуры, членов интерфейса или
необъявленного типа видно как `type-signatures`, даже если имена экспортов не
изменились. `pnpm check:api-reference`
проверяет, что `docs/api-reference.generated.md` соответствует golden.
Все три проверки входят в `pnpm verify`; новый пакет из `scripts/scaffold.mjs`
получает карту сразу.

## Приватные модули и старые имена

Публикация 2.0.0 не отменяет уже опубликованные в npm MIT-версии старых
пакетов и не стирает историю Git. Меры для приватного контура:

- приватные модули не публикуются под старыми публичными именами
  (`@angarika/billing`, `@angarika/payments`) и не продолжают их
  semver-линию 1.x; используются отдельные имена или линия `2.x+`;
- для приватных модулей заводится **отдельный scope** (например,
  `@angarika-private/*`), а не общий `@angarika`: привязка всего scope к
  приватному реестру сломает установку публичных `@angarika/core` и других
  пакетов, если реестр не проксирует npmjs. Отдельный scope привязывается
  явно (`@angarika-private:registry=<private-registry>` в `.npmrc`
  приватного репозитория и `publishConfig`);
- после публикации 2.0.0 старые публичные имена помечаются `npm deprecate`
  с указанием замены. Ориентировочные команды (выполнять после релиза, из
  окружения с npm-логином):

  ```bash
  npm deprecate "@angarika/cors@<=1.22.1" "Merged into @angarika/core; see migration-2.0.md"
  npm deprecate "@angarika/rate-limit@<=1.22.1" "Merged into @angarika/core; see migration-2.0.md"
  npm deprecate "@angarika/metrics@<=1.22.1" "Merged into @angarika/core and @angarika/node; see migration-2.0.md"
  npm deprecate "@angarika/queue-sqlite@<=1.22.1" "Use @angarika/sqlite#createQueue; see migration-2.0.md"
  npm deprecate "@angarika/storage-sqlite@<=1.22.1" "Use @angarika/sqlite#createStorage; see migration-2.0.md"
  npm deprecate "@angarika/file-server@<=1.22.1" "Merged into @angarika/node; see migration-2.0.md"
  npm deprecate "@angarika/queue@<=1.22.1" "Merged into @angarika/db; see migration-2.0.md"
  npm deprecate "@angarika/storage@<=1.22.1" "Merged into @angarika/db; see migration-2.0.md"
  npm deprecate "@angarika/migrations@<=1.22.1" "Merged into @angarika/db; see migration-2.0.md"
  npm deprecate "@angarika/client-generator@<=1.22.1" "Renamed to @angarika/client; see migration-2.0.md"
  npm deprecate "@angarika/render-react@<=1.22.1" "Renamed to @angarika/render; see migration-2.0.md"
  npm deprecate "@angarika/billing@<=1.22.1" "Private module; public line is deprecated and not part of Angarika 2.0"
  npm deprecate "@angarika/payments@<=1.22.1" "Private module; public line is deprecated and not part of Angarika 2.0"
  ```

  Это операционный чек-лист, а не автоматический шаг `scripts/release.mjs`:
  deprecate меняет registry-метаданные и необратим без `npm deprecate --undo`.

Публичные документы и ADR не должны содержать путей, имён функций, номеров
миграций, схем и маршрутов приватных модулей. `CHANGELOG.md` сохранён как
историческая запись с явным предупреждением; конкретные security-подсказки
из старых записей удаляются. Правило проверяется гейтом
`node scripts/check-private-leaks.mjs` (входит в `pnpm verify`), а
`scripts/release.mjs` не пишет в CHANGELOG коммиты приватных модулей.

## Scaffold пакета

```bash
node scripts/scaffold.mjs cache --desc "Кэш на порту"
```

Создаёт `packages/backend/cache`: `package.json` (deps — только ядро),
`tsconfig.json` / `tsconfig.build.json`, `src/index.ts` и тест-заглушку.
`--out <dir>` — для проверки в временном каталоге.

## Проверка

```bash
pnpm verify                           # единый гейт: build/exports/lint/typecheck/тесты
pnpm check:packages                   # только публичная граница (после build)
pnpm check:naming                     # ADR 0009: имена пакетов, подпути, экспорты
pnpm review:release --version 3.5.0   # после --prepare: версии/golden/registry
pnpm review:ai 3.5.0                  # пакет для независимого AI-ревью
node scripts/release.mjs minor        # dry-run на текущем HEAD
node --check scripts/release.mjs
```

Детерминированный gate встроен в `release.mjs --prepare/--publish` и в
`Publish` workflow. AI-ревью обязательно до тега: правила и формат вердикта —
[release-review.md](release-review.md).

`verify` запускает тесты последовательно (`--workspace-concurrency=1`):
параллельный прогон на Windows изредка роняет worker IPC (`Channel closed`),
и тогда локальный зелёный перестаёт быть равен CI. Не «оптимизировать»
обратно без замены воркеров на стабильные.

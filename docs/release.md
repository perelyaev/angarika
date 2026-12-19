# Релиз и scaffold

> Версии `1.21.0` уже в registry. Изменения после неё (defineFeature, пилоты,
> golden path, billing `dead_seq`, API-golden) требуют нового минора — минимум
> `1.22.0`: иначе `npm install` шаблона продолжит ставить старый CLI, и
> golden path «из registry» будет падать не из-за кода.

## Релиз монорепы

```bash
node scripts/release.mjs patch        # dry-run: план + changelog
node scripts/release.mjs minor
node scripts/release.mjs 0.2.0
node scripts/release.mjs minor --publish   # реально: bump + changelog + npm publish
```

- **Единый источник версии** — `package.json` в корне; все пакеты получают ту
  же версию (синхронные версии, см. api.md). `VERSION` в ядре синхронизируется
  там же — его читает MCP `serverInfo`.
- **Changelog** — из conventional commits с последнего тега (`git describe
--tags`); группы `feat/fix/perf/docs/test/bench/...`, хеши и scope.
- **Порядок публикации** — ядро → надстройщики:
  `core → cors → metrics → testing → mail → storage → storage-sqlite →
migrations → rate-limit → queue → queue-sqlite → node → payments → billing → auth → openapi → mcp →
hub → file-server → websocket → client-generator → react → vue → render-react →
create-angarika → cli` (весь `PUBLISH_ORDER`). Адаптеры React/Vue едут сразу после
  генератора: они зависят от его контракта (`AbortSignal` в `init`).
  `@angarika/render-react` идёт после них: его runtime зависит только от `core`,
  а React — peer-зависимость. `@angarika/migrations` едет
  сразу после `storage-sqlite`: SQLite-драйвер миграций живёт в адаптере, а сам
  пакет миграций не тянет ни одной runtime-зависимости. `queue-sqlite` едет
  после `queue` и использует тот же SQLite-драйвер миграций.
- **По умолчанию dry-run**: без `--publish` ничего не пишется и не
  публикуется.
- **Bump, сборка и коммит — до публикации; тег — после**. Перед коммитом
  пересобираются `dist`, чтобы `VERSION` в публикуемых пакетах не отставал от
  манифестов.
- `--skip-tests` — осознанный выход (тесты уже прогнаны вручную); **в CI не
  использовать**: это последнее место, где тесты можно случайно обойти.
- **2FA**: серия пакетов из `PUBLISH_ORDER` может не влезть в TTL одного OTP. Передайте
  код через `NPM_OTP=123456 node scripts/release.mjs 0.1.0 --publish` —
  скрипт добавит `--otp` к каждой публикации. Повторный запуск безопасен:
  уже опубликованная версия пропускается.
- **Пост-проверка публикации**: после каждого `pnpm publish` скрипт поллит
  registry до появления версии и сверяет `dist.integrity` с SHA-512
  скачанного tarball (`waitForPublished`). Только после подтверждения всех
  пакетов ставится тег. Таймаут — `RELEASE_VERIFY_TIMEOUT_MS` (300 000 мс),
  интервал — `RELEASE_VERIFY_INTERVAL_MS` (2 000 мс).
- **Сетевые сбои**: проверки `isPublished`/tarball идут с backoff (5 попыток).
  Если прогон всё же упал — просто повторите ту же команду; уже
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

Публикация требует npm-логина; скрипт не хранит и не запрашивает токены.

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
статически из `.d.ts` без `type`-экспортов. `pnpm check:api-reference`
проверяет, что `docs/api-reference.generated.md` соответствует golden.
Все три проверки входят в `pnpm verify`; новый пакет из `scripts/scaffold.mjs`
получает карту сразу.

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
node scripts/release.mjs minor        # dry-run на текущем HEAD
node --check scripts/release.mjs
```

`verify` запускает тесты последовательно (`--workspace-concurrency=1`):
параллельный прогон на Windows изредка роняет worker IPC (`Channel closed`),
и тогда локальный зелёный перестаёт быть равен CI. Не «оптимизировать»
обратно без замены воркеров на стабильные.

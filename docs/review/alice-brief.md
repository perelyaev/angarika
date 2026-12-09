# Ревью Angarika 1.6.0 — бриф для внешнего ревьюера

Скопируй этот текст в чат Алисы (или передай разработчику). Секретов внутри нет.

---

## Контекст

Проект: **Angarika** — TypeScript-фреймворк для backend на Web Fetch API,
single-node production v1, schema-first IR и генерация артефактов.

- Репозиторий: https://github.com/perelyaev/angarika
- Релиз: **v1.6.0**, 22 релизных пакета (21 `@angarika/*` + `create-angarika`);
  в `docs/review/` 23 файла — 22 карточки пакетов + индекс
- Репозиторий публичный: `visibility: PUBLIC` (проверено через GitHub API)
- Node 24, ESM, strict TypeScript, pnpm, Vitest
- Пакеты опубликованы в npm: `@angarika/core`, `node`, `websocket`,
  `storage`, `storage-sqlite`, `migrations`, `auth`, `mail`, `queue`,
  `rate-limit`, `hub`, `metrics`, `cors`, `file-server`, `openapi`, `mcp`,
  `client-generator`, `testing`, `react`, `vue`, `cli`
- Продукт single-node: SQLite, in-memory queue/rate-limit, без HA/Redis

## Regression from 1.5.0 review — проверить явно

Эти пункты нельзя потерять между релизами:

- [ ] `packages/backend/mail/src/fixtures/key.pem`: тестовый **зашифрованный**
      ключ (passphrase `test`), не публикуется в npm (`files: ["dist"]`),
      рядом добавлен `fixtures/README.md`; убедиться, что это не production-секрет.
- [ ] `@angarika/storage-sqlite`: `engines.node >= 24` уже объявлен; проверить,
      что `node:sqlite` не используется на неподдерживаемом Node.
- [ ] `create-angarika`: пакет состоит из `bin/`, `template/`, `test/` —
      отдельного `src/` нет by design; проверить, что bin не пустой и шаблон
      не тянет react/vue в backend.

## Что просим отревьюить в первую очередь

1. **Безопасность**
   - `packages/backend/node/src/index.ts`: `resolveClientIp`, trusted proxies,
     лимиты тела/заголовков, security headers
   - `packages/backend/static/src/index.ts`: traversal/симлинки, Range/HEAD/304
   - `packages/backend/auth/src/**`: JWT alg/iss/aud/exp, секреты
   - `packages/backend/mail/src/**`: header injection, TLS
   - `packages/backend/migrations/src/**`: SQL/transaction/checksum/path traversal

2. **Публичный API и semver 1.x**
   - `packages/backend/core/src/app.ts`, `context.ts`, `middleware.ts`
   - `packages/tools/cli/src/types.ts`: plugin contract `contractVersion = 1`

3. **Новый тикет `cli.scan-routes`**
   - `packages/tools/cli/src/route-scan.ts`
   - `packages/tools/cli/src/commands/route-list.ts`
   - AST-подобный парсер экспортов **без исполнения** `page.tsx`
   - `[id] → :id`, `create/update/remove.ts → POST/PATCH/DELETE`
   - `route`-экспорт → SOURCE=override
   - конфликт «путь + метод» валит `route:list` и `angarika build`
   - operationId от пути, не от имени файла
   - **тест-гвоздь:** переименование/перенос файла не меняет operationId и IR
   - `route:list --json/--filter/--verbose`

4. **Надёжность**
   - graceful shutdown, WS backpressure, очередь in-memory (at-most-once)
   - `angarika dev --web`: сигналы, kill-tree, Windows
   - `db:migrate/status/rollback/seed`: транзакции и откат

5. **Frontend-адаптеры**
   - `packages/frontend/react`, `packages/frontend/vue`
   - abort на unmount/deps, stale-ответы, StrictMode, SSR
   - `useSubscription`: cleanup, close, reconnect

## Как получить код и проверить

```bash
git clone https://github.com/perelyaev/angarika.git
cd angarika/backend
corepack enable
pnpm install --frozen-lockfile
pnpm verify
pnpm --filter @angarika/cli test   # точечно: route-scan/route:list
```

`pnpm verify` = build + lint + typecheck + тесты последовательно.
Ожидаемо: всё зелёное; тесты пакетов лежат рядом с исходниками в `src/*.test.ts`.

## Чек-листы по приоритетам

### P1 — безопасность

- [ ] `resolveClientIp`: multi-hop XFF, trusted CIDR (включая IPv6), нет заголовка → peer, спуф не обходит rate-limit
- [ ] static: `../`, `%2e%2e`, null-byte, symlink за root, dotfiles, Windows `\`
- [ ] JWT: `alg=none`, чужой ключ, clock skew, timing-safe сравнение
- [ ] mail: CRLF в заголовках/теме; фикстурный ключ не production
- [ ] migrations: инъекции в идентификаторах, checksum, частичный DDL в SQLite, rollback

### P3 — route-scan

- [ ] парсинг экспортов без исполнения side-effect в `page.tsx`
- [ ] `[seg] → :param`, вложенность, конфликт `[id]`/`[slug]`
- [ ] `create.ts → POST`, `update.ts → PATCH`, `remove.ts → DELETE`, `page.tsx → GET`
- [ ] `route`-override и корректный SOURCE
- [ ] конфликт путь+метод валит build с двумя файлами и SOURCE
- [ ] operationId от пути; тест-гвоздь на переименование/перенос
- [ ] legacy `*.page.tsx` со скобкой
- [ ] регистр путей на Windows/чувствительных ФС

### P4 — жизненный цикл

- [ ] shutdown: stop accepting → drain WS → flush queue → close SQLite
- [ ] WS backpressure: `bufferedAmount`, slow client не блокирует broadcast
- [ ] `dev --web`: SIGINT/SIGTERM, нет зомби

### P5 — React/Vue

- [ ] cleanup/abort на unmount и scope dispose
- [ ] StrictMode-двойной вызов
- [ ] SSR без `window`/fetch
- [ ] утечки watcher/подписок

## Формат ответа

Нужны:

- **block** — уязвимость/потеря данных/breaking API;
- **changes requested** — конкретный файл, строка, сценарий, ожидаемое поведение;
- **nit** — стиль/доки, не блокирует;
- **approve** — только если build/typecheck/test зелёные и чек-лист закрыт.

Приоритет: безопасность → потеря данных → публичный API → DX/производительность.

## Ограничения, которые не считаем багом

- single-node: нет HA/Redis/распределённых блокировок;
- `queue` намеренно in-memory, at-most-once, durable-адаптер — следующий тикет;
- внешний dead-man отклонён владельцем продукта;
- `route:list --diff`, рендеринг `page.tsx`, `revalidate` — вне текущего тикета;
- статья в блоге — черновик, не публиковалась.

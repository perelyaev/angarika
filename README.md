# Angarika

Открытый бэкенд-фреймворк для российских приложений.

- Ядро — TypeScript, Web Fetch API (`Request`/`Response`), без зависимостей от Node.
- Порты для «тяжёлых» частей: validation, crypto, queue — сегодня TS, позже Rust/WASM и Go-sidecar.
- Никаких NestJS/Express: явные роуты, middleware и контекст.

## Пакеты

| Пакет | Что внутри |
| --- | --- |
| `@angarika/backend-core` | `App`, `Router`, `Context`, `HttpError`, middleware, контракты портов. Без `node:*` |
| `@angarika/backend-node` | Транспорт `node:http` поверх стандартных `Request`/`Response` |
| `@angarika/backend-validation` | Свой валидатор со скомпилированными схемами (в работе) |
| `@angarika/backend-auth` | JWT и middleware аутентификации (план) |

Позже по той же схеме: `@angarika/frontend-*`, `@angarika/cms-*`.

## Быстрый старт

```ts
import { createApp } from '@angarika/backend-core';
import { listen } from '@angarika/backend-node';

const app = createApp();

app.get('/health', () => ({ ok: true }));
app.get('/users/:id', (ctx) => ({ id: ctx.params.id }));

listen(app, { port: 3000 });
```

## Команды

```bash
pnpm install
pnpm build        # сборка всех пакетов
pnpm test         # тесты
pnpm typecheck    # проверка типов (собирает ядро, чтобы node видел его типы)
pnpm lint         # ESLint (strict + запрет console.* в пакетах)
pnpm format       # Prettier
```

## Принципы

- **Ноль runtime-зависимостей** в ядре и транспорте.
- **Ядро не импортирует `node:*`** — поэтому работает в Bun/Deno; всё платформенное живёт в `@angarika/backend-node`.
- **Порты вместо жёстких связей**: синхронные для горячего пути (валидация, кодек, роутер), асинхронные для sidecar (очереди, БД, почта).
- **Комментарии объясняют «почему»**, а не «что»: код должен читаться без них.

## Лицензия

MIT.

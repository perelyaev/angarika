# Angarika

Открытый бэкенд-фреймворк для российских приложений.

- Ядро — TypeScript, Web Fetch API (`Request`/`Response`), работает на Node/Bun/Deno/Workers.
- Порты для «тяжёлых» частей: router, validator, crypto, queue — TS сегодня, Rust/WASM и Go-sidecar завтра.
- Никаких NestJS/Express: явные роуты, middleware и контекст.

## Статус

Каркас. Следующий шаг — ядро: router, middleware, context, errors.

## Структура

```
packages/core   @angarika/core — ядро фреймворка
apps/           примеры и тестовые приложения
```

## Лицензия

MIT.

# Angarika

TypeScript-бэкенд на явных контрактах: маршруты, валидация, OpenAPI и SSR-страницы
без магии и без скрытого рантайма. Один `createApp`, стандартные `Request`/`Response`
и типы, которые не расходятся с поведением.

## Быстрый старт

```bash
npm create angarika@latest my-api
cd my-api
npm install
npm run dev
```

Через минуту: `http://127.0.0.1:3000` отвечает JSON, а `angarika route:list`
показывает IR. Полное руководство — [Быстрый старт](/docs/getting-started).

## Что внутри

- **Ядро без зависимостей.** `@angarika/core` не импортирует `node:*`: транспорт
  подключается отдельно (`@angarika/node`).
- **Один источник правды.** Роуты, схемы и ответы дают IR, из которого
  генерируются OpenAPI, клиент и MCP-инструменты.
- **Явные контракты.** Стандартная валидация схем (zod, valibot, arktype) на
  границе; ошибки — единый JSON-конверт с `requestId`.
- **SSR-страницы без гидратации.** `@angarika/render-react` рендерит
  `app/**/page.tsx` и `page.md` в HTML: layouts, markdown, ноль клиентского
  бандла.

## Документация

- [Быстрый старт](/docs/getting-started) — установка и первый проект.
- [Маршруты](/docs/routing) — файловые конвенции `app/`.
- [Очереди](/docs/queue) — `QueuePort` и SQLite-адаптер.
- [React и страницы](/docs/react) — layouts, markdown и SSR.
- [CLI](/docs/cli) — команды `angarika`.
- [Деплой](/docs/deployment) — systemd, nginx и healthcheck.
- [FAQ](/docs/faq) — короткие ответы.

## Философия

Angarika не прячет HTTP за абстракциями: у запроса есть метод, путь, заголовки и
тело, а у ответа — статус и тело. Всё остальное (валидация, guards, метрики)
подключается middleware и портами, а не магическим глобальным состоянием.

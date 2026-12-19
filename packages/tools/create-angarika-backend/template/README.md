# {{name}}

Приложение на [Angarika](https://angarika.ru) — ноль зависимостей в ядре,
Web Fetch API, типизированные маршруты.

## 5 минут до первого ответа

```bash
npm install
npm run doctor
npm run dev
```

```bash
curl http://127.0.0.1:3000/
curl http://127.0.0.1:3000/hello/мир
```

## Маршруты

`src/app.ts` — `createApp().get(...)`: те же Web `Request`/`Response`, что в
браузере. Дальше: `POST` с `body`-схемой, guards, OpenAPI/MCP/клиент из IR.

`src/server.ts` запускает сервер; `src/app.ts` можно импортировать без
side-effect. Скрипты: `npm run build`, `npm test`, `npm run typecheck`.
После `npx angarika add pwa` доступен `npm run deploy-check`.

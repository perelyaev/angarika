# Ревью: @angarika/websocket

- **Версия:** 1.5.0
- **Каталог:** `packages/backend/node-ws`
- **Пакет опубликован:** да, npm `latest`

## 1. Назначение

WS поверх ws: upgradeWebSockets/websocket(app), WsSocket, subprotocol, backpressure, close, per-message deflate.

## 2. Публичный API

- `websocket(app)`
- `upgradeWebSockets (deprecated alias)`
- `WsSocket`
- `WebSocketOptions`

## 3. Зависимости и границы

- Runtime: @angarika/core, ws
- Package dependencies: @angarika/core, @angarika/node, ws
- Peer: нет

## 4. Что смотреть в коде

- Upgrade только после guards/валидации
- Backpressure: bufferedAmount/политика
- Закрытие сокетов при shutdown и ошибках
- Subprotocol negotiation
- Ограничения размера сообщений

## 5. Риски и известные ограничения

- Doс: нет auto-reconnect (это клиент)
- Single-process hub; sticky sessions не решаются транспортом
- Утечки сокетов при ошибках upgrade

## 6. Файлы в ревью

Исходники (4):

- `src/index.test.ts`
- `src/index.ts`
- `src/ws-socket.test.ts`
- `src/ws-socket.ts`

Тесты (2):

- `src/index.test.ts`
- `src/ws-socket.test.ts`

## 7. Как проверить

```bash
pnpm --filter @angarika/websocket build
pnpm --filter @angarika/websocket typecheck
pnpm --filter @angarika/websocket test
```

## 8. Чек-лист ревьюера

- [ ] Публичный API соответствует README и semver 1.x
- [ ] Нет `node:*` там, где пакет должен быть runtime-neutral
- [ ] Ошибки и границы (пустые входы, лимиты, таймауты) покрыты тестами
- [ ] Нет секретов/сырых путей в логах и метриках
- [ ] Документация и примеры не расходятся с кодом
- [ ] Нет скрытых breaking-изменений относительно 1.5.0

## 9. Вердикт

`pending` — заполняется ревьюером: approve / changes requested / block, с ссылками на строки.

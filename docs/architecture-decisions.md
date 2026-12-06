# Архитектурные решения

## Dev-валидация ответа

- Глобальный флаг — `createApp({ validateResponses: true })`;
  точечный override — `validateResponse` на роуте (`false` отключает
  глобальный, `true` включает локально).
- Включённая проверка не меняет статус ответа: расхождение с response-схемой
  пишется как `response.validation` в логгер. Это цена предупреждения в
  разработке, а не 500 в проде.
- По умолчанию выключено (0.11.0). **Намерение:** если в проекте появится
  dev-режим, валидация ответов должна включаться в нём по умолчанию — тот же
  принцип безопасного дефолта, где цена ошибки — предупреждение.

```ts
const app = createApp({ validateResponses: true });

app.get('/strict', {
  response: UserSchema,
  handler: () => user, // проверяется
});

app.get('/legacy', {
  response: UserSchema,
  validateResponse: false, // локально выключено, глобальный флаг не мешает
  handler: () => legacyUser,
});
```

## HTTP-заголовки и folding

RFC 5322 folding применяется к «сырым» заголовкам; RFC 2047 encoded-words
режутся по code points и складываются только между словами. Разрезать
base64-последовательность encoded-word нельзя — получатель соберёт мусор.

## SQLite и память

`StoragePort` один, семантика TTL одна. Для комнат с высокой частотой
broadcast и history — memory; SQLite выбирают, когда persistence важнее
микросекунд (hub + SQLite: p50 8,3 µs против 3,7 µs на 1000 сокетах).

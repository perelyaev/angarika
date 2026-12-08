# Ревью: @angarika/mail

- **Версия:** 1.5.0
- **Каталог:** `packages/backend/mail`
- **Пакет опубликован:** да, npm `latest`

## 1. Назначение

MailPort, SMTP-транспорт, шаблоны/заголовки, защита от инъекций.

## 2. Публичный API

- `createSmtpMailer`
- `MailPort`
- `MailMessage`

## 3. Зависимости и границы

- Runtime: @angarika/core
- Package dependencies: @angarika/core
- Peer: нет

## 4. Что смотреть в коде

- Header injection (From/To/Subject)
- TLS/STARTTLS и require_tls
- Таймауты/retry
- HTML/text, вложения, размеры

## 5. Риски и известные ограничения

- Секреты SMTP в логах
- Открытый relay
- Ошибки доставки не должны раскрывать internals

## 6. Файлы в ревью

Исходники (5):

- `src/fixtures/cert.pem`
- `src/fixtures/key.pem`
- `src/index.ts`
- `src/smtp.test.ts`
- `src/smtp.ts`

Тесты (1):

- `src/smtp.test.ts`

## 7. Как проверить

```bash
pnpm --filter @angarika/mail build
pnpm --filter @angarika/mail typecheck
pnpm --filter @angarika/mail test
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

# Angarika demo

Живое демо: **https://demo.angarika.ru**

Одна схема — HTTP API, OpenAPI, MCP tools, клиент, WS и статика. На странице
есть контактная форма: `POST /contact` валидирует вход по схеме и отправляет
письмо через `SmtpMail` → собственный Postfix с DKIM.

## Переменные окружения

```bash
PORT=8790
CONTACT_TO=demo@angarika.ru
SMTP_HOST=mail.angarika.ru
SMTP_PORT=587
SMTP_USER=info@angarika.ru
SMTP_PASS=...
SMTP_FROM=info@angarika.ru
SMTP_SECURE=0
```

Секреты — только в `/etc/angarika-demo/demo.env` (600), не в репозитории.

## Локально

```bash
pnpm --filter angarika-demo start
# http://127.0.0.1:8790
```

## Анти-спам

- rate limit по IP: 5 сообщений в час; ключ — `ctx.ip`, транспорт доверяет
  `X-Forwarded-For` только `TRUSTED_PROXIES` (по умолчанию `127.0.0.1`).
  В текущей HAProxy-схеме demo получает `send-proxy-v2` и реальный `ctx.ip`,
  поэтому лимит per-IP; см. `docs/deploy.md`;
- honeypot `website`: заполнен → фейковый `200`, письмо не уходит;
- лимиты полей заданы схемой.

Капчи нет — по скоуп-гейту.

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

## Billing dogfooding

Demo — первый живой потребитель связки `payments → queue → billing`:

- `POST /payments/webhook` (rawBody) отдаёт `200` только после durable
  enqueue в SQLite-очередь (`BILLING_QUEUE_DB`);
- queue worker вызывает `billing.apply(event)`; ack очереди — только после
  commit inbox/ledger/outbox;
- `POST /billing/invoices`, `GET /billing/invoices/:id`,
  `POST /billing/invoices/:id/payments` — HTTP-адаптер `@angarika/billing/http`.
  Нужен `Authorization: Bearer $DEMO_TOKEN` (в demo это `demo-token`);
- read-only `GET /billing/admin/inbox` и `GET /billing/admin/outbox/dead`
  доступны только principal с ролью admin. Они отдают сырые события и payload
  — защита целиком на хосте; это публичное демо, не production-панель;
- на публичном demo `DEMO_TOKEN` известен из README, поэтому admin-маршруты
  фактически открыты любому, кто прочитал этот файл; так и задумано для
  memory-provider demo, не для реальных платёжных данных;
- pending outbox-эффекты переживают рестарт, `pollOutbox` доставляет их с
  `effectKey` для идемпотентного получателя.

Секрет вебхука memory-provider: `PAYMENTS_WEBHOOK_SECRET` из env (минимум 16
символов). Если не задан, при старте генерируется эфемерный секрет и пишется
в лог — только для demo; в реальном провайдере секрет не логируется.

Ручной проход цепочки (dev-only, подписанный memory-вебхук; не HTTP-маршрут):

```bash
PAYMENTS_WEBHOOK_SECRET=change-me-demo-webhook-secret \
  pnpm --filter angarika-demo start

PAYMENTS_WEBHOOK_SECRET=change-me-demo-webhook-secret \
  DEMO_URL=http://127.0.0.1:8790 \
  node demo/scripts/billing-simulate.mjs
```

Скрипт создаёт счёт, стартует payment attempt, подписывает `payment.succeeded`
исходным JSON и ждёт перехода счёта в `paid`. В production demo секрет должен
быть задан в `/etc/angarika-demo/demo.env`, а не в репозитории.

## Анти-спам

- rate limit по IP: 5 сообщений в час; ключ — `ctx.ip`, транспорт доверяет
  `X-Forwarded-For` только `TRUSTED_PROXIES` (по умолчанию `127.0.0.1`).
  В текущей HAProxy-схеме demo получает `send-proxy-v2` и реальный `ctx.ip`,
  поэтому лимит per-IP; см. `docs/deploy.md`;
- honeypot `website`: заполнен → фейковый `200`, письмо не уходит;
- лимиты полей заданы схемой.

Капчи нет — по скоуп-гейту.

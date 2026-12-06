# Живое демо: контактная форма на Angarika

**https://demo.angarika.ru**

Демо — не макет: форма обратной связи работает на тех же пакетах, что
публикуются в npm. Одна схема даёт HTTP-роут, валидацию, OpenAPI, MCP-тул,
клиент и статику.

## Что происходит при отправке

1. `POST /contact` принимает имя, email и сообщение.
2. Схема `Contact` в IR валидирует email и лимиты; невалидный вход — `400`.
3. Rate limit по IP и honeypot отсекают ботов; honeypot отвечает фейковым
   успехом, чтобы не подсказывать оператору антибот-фермы.
4. Письмо уходит через `SmtpMail` на submission-порт собственного Postfix.
5. Postfix подписывает письмо DKIM (`d=angarika.ru, s=mail`) и доставляет в
   отдельный ящик `demo@angarika.ru`.
6. `Reply-To` — email посетителя, поэтому ответ уходит ему, а не на `info@`.

## Код

Схема и роут:

```ts
const Contact = z.object({
  name: z.string().min(1).max(80),
  email: z.email().max(120),
  message: z.string().min(1).max(2000),
  website: z.string().optional(), // honeypot
});

app.post('/contact', {
  body: Contact,
  response: z.object({ ok: z.literal(true) }),
  handler: async (ctx) => {
    if (ctx.body.website) return { ok: true }; // боту — фейковый успех
    await mail.send({
      to: 'demo@angarika.ru',
      replyTo: ctx.body.email,
      subject: `Contact form: ${ctx.body.name}`,
      text: ctx.body.message,
    });
    return { ok: true };
  },
});
```

Транспорт — десять строк конфигурации:

```ts
const mail = new SmtpMail({
  host: 'mail.angarika.ru',
  port: 587,
  from: 'info@angarika.ru',
  user: 'info@angarika.ru',
  pass: process.env.SMTP_PASS,
});
```

`from` — аутентифицированный пользователь submission, поэтому заголовок
`From` и envelope-from совпадают, а DKIM-выравнивание держится само.

## Проверено вживую

- форма → письмо в `demo@` с `Reply-To` посетителя;
- Port25: `SPF pass`, `DKIM pass`, HELO `mail.angarika.ru`;
- невалидный email — `400`; honeypot — `200` без письма; превышение
  rate limit — `429`.

## Деплой

Демо живёт отдельным юнитом `angarika-demo` под своим пользователем,
слушает `127.0.0.1`; снаружи — только nginx с TLS. Секреты — в
`/etc/angarika-demo/demo.env` (600), не в репозитории. HAProxy на :443
отдаёт demo на `127.0.0.1:9445` с `send-proxy-v2`; nginx принимает
`proxy_protocol`, поэтому `ctx.ip` — реальный адрес клиента и лимит per-IP.

Каталог данных (`DEMO_DATA_DIR`, по умолчанию `demo/.data`) должен быть
записываемым для `angarika-demo`; при `ProtectSystem=strict` нужен
`ReadWritePaths=/srv/angarika/backend/demo/.data` в drop-in юнита.

Сайт: https://angarika.ru · Демо: https://demo.angarika.ru

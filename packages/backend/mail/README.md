# @angarika/backend-mail

SMTP-отправка для Angarika: реализация `MailPort` через **submission-релей**.

## Контракт

`SmtpMail` — клиент релея, **не** MX-клиент:

- подключается к SMTP-серверу (587 STARTTLS или 465 implicit TLS);
- проходит `AUTH`, отправляет `MAIL FROM` / `RCPT TO` / `DATA` / `QUIT`;
- не резолвит MX, не держит очередь, не обрабатывает bounce'ы;
- не поддерживает вложения и шаблоны — по скоуп-гейту.

Подходит для своего Postfix/OpenDKIM (письмо уходит на 587, релей подписывает
и доставляет) или внешнего SMTP-провайдера.

```ts
import { SmtpMail } from '@angarika/backend-mail';

const mail = new SmtpMail({
  host: 'mail.angarika.ru',
  port: 587,
  from: 'info@angarika.ru',
  user: 'info@angarika.ru',
  pass: process.env['MAIL_PASSWORD'],
});

await mail.send({
  to: 'user@example.com',
  subject: 'Привет',
  text: 'Текст письма',
});
```

`from` живёт в конфиге транспорта, а не в сообщении: почтовая идентичность
принадлежит учётным данным релея, а заголовок `From` и envelope-from совпадают
(требование DMARC-выравнивания).

## Что делает

- **RFC 2047** для не-ASCII `Subject` (`=?UTF-8?B?...?=`);
- **8BITMIME** для тела, если сервер его предлагает, иначе base64;
- **dot-stuffing** строк, начинающихся с `.`;
- проверка строки ≤ 998 байт;
- различение `4xx` (временная, `SmtpError.temporary = true`) и `5xx`
  (постоянная, `temporary = false`);
- `AUTH PLAIN` / `AUTH LOGIN`, `STARTTLS` (587) и implicit TLS (465);
- таймауты и `QUIT` после успешной отправки.

## Ограничения

Нет вложений, HTML-шаблонов, MX-резолвинга, очереди и bounce-обработки.
Вложения и шаблоны — отдельный скоуп, когда появится реальная нужда.

MIT © Angarika contributors

# @angarika/mail

SMTP sending for Angarika: a `MailPort` implementation over a **submission
relay**.

## Contract

`SmtpMail` is a relay client, **not** an MX client:

- connects to an SMTP server (587 STARTTLS or 465 implicit TLS);
- runs `AUTH`, sends `MAIL FROM` / `RCPT TO` / `DATA` / `QUIT`;
- does not resolve MX, keep a queue, or handle bounces;
- does not support attachments or templates — by scope gate.

It fits your own Postfix/OpenDKIM (mail goes to 587, the relay signs and
delivers) or an external SMTP provider.

```ts
import { createSmtpMail } from '@angarika/mail';

const mail = createSmtpMail({
  host: 'mail.angarika.ru',
  port: 587,
  from: 'info@angarika.ru',
  user: 'info@angarika.ru',
  pass: process.env['MAIL_PASSWORD'],
});

await mail.send({
  to: 'user@example.com',
  subject: 'Hello',
  text: 'Message text',
});
```

`from` lives in the transport config, not in the message: mail identity belongs
to the relay credentials, and the `From` header and envelope-from match (a
DMARC alignment requirement).

## What it does

- **RFC 2047** for a non-ASCII `Subject` (`=?UTF-8?B?...?=`);
- **8BITMIME** for the body if the server offers it, otherwise base64;
- **dot-stuffing** of lines starting with `.`;
- line length check of ≤ 998 bytes;
- distinguishes `4xx` (temporary, `SmtpError.temporary = true`) from `5xx`
  (permanent, `temporary = false`);
- `AUTH PLAIN` / `AUTH LOGIN`, `STARTTLS` (587), and implicit TLS (465);
- timeouts and `QUIT` after a successful send.

## Limits

No attachments, HTML templates, MX resolution, queue, or bounce handling.
Attachments and templates are a separate scope for when there is real need.

## Testing

`SmtpMail` проходит общий `describeMailContract` из `@angarika/testing`
рядом с memory-эталоном `MemoryMail`; для тестов приложения без сети
используйте `MemoryMail`.

Docs: https://angarika.ru

MIT © Angarika contributors

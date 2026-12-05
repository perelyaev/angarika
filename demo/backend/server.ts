import { listen } from '@angarika/backend-node';
import { upgradeWebSockets } from '@angarika/backend-node-ws';
import { SmtpMail } from '@angarika/backend-mail';
import { createDemoApp } from './app.js';

const smtpHost = process.env.SMTP_HOST;
const smtpFrom = process.env.SMTP_FROM;

const mail =
  smtpHost === undefined || smtpFrom === undefined
    ? undefined
    : new SmtpMail({
        host: smtpHost,
        port: Number(process.env.SMTP_PORT ?? 587),
        from: smtpFrom,
        secure: process.env.SMTP_SECURE === '1',
        ...(process.env.SMTP_USER === undefined ? {} : { user: process.env.SMTP_USER }),
        ...(process.env.SMTP_PASS === undefined ? {} : { pass: process.env.SMTP_PASS }),
      });

const app = createDemoApp({
  ...(mail === undefined ? {} : { mail }),
  ...(process.env.CONTACT_TO === undefined ? {} : { contactTo: process.env.CONTACT_TO }),
});

const handle = listen(app, {
  port: Number(process.env.PORT ?? 8787),
  host: '127.0.0.1',
  shutdownTimeout: 5000,
  upgrade: upgradeWebSockets(app),
});

await handle.ready();
console.log(`demo: http://127.0.0.1:${String(handle.port)}`);
console.log(
  mail === undefined ? 'mail: disabled (SMTP_HOST/SMTP_FROM не заданы)' : 'mail: smtp relay',
);

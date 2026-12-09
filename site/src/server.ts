import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { serve, stderrLogger } from '@angarika/node';
import { Metrics, startMetricsServer } from '@angarika/metrics';
import { SmtpMail } from '@angarika/mail';
import { createSiteApp } from './app.js';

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

const contactLimit = Number(process.env.CONTACT_LIMIT ?? '5');
if (!Number.isSafeInteger(contactLimit) || contactLimit <= 0) {
  throw new Error('CONTACT_LIMIT должен быть положительным целым');
}

const metrics = new Metrics(process.env.APP_VERSION ?? '0.0.0');
const metricsServer = startMetricsServer(metrics, Number(process.env.METRICS_PORT ?? 9464));

const app = createSiteApp({
  ...(mail === undefined ? {} : { mail }),
  ...(process.env.CONTACT_TO === undefined ? {} : { contactTo: process.env.CONTACT_TO }),
  contactLimit,
  logger: stderrLogger(),
  metrics,
});

const READY_FILE = fileURLToPath(new URL('../static/index.html', import.meta.url));

const handle = serve(app, {
  port: Number(process.env.PORT ?? 8080),
  host: process.env.HOST ?? '127.0.0.1',
  trustedProxies: (process.env.TRUSTED_PROXIES ?? '127.0.0.1')
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value !== ''),
  health: { readyCheck: () => existsSync(READY_FILE) },
  shutdownTimeout: 5000,
});

await handle.ready();
console.log(`site: http://127.0.0.1:${String(handle.port)}`);
console.log(mail === undefined ? 'mail: disabled' : 'mail: smtp relay');

let stopping = false;
const stop = async (): Promise<void> => {
  if (stopping) return;
  stopping = true;
  await handle.shutdown();
  await metricsServer.close();
  process.exit(0);
};
process.on('SIGTERM', () => void stop());
process.on('SIGINT', () => void stop());

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listen, stderrLogger } from '@angarika/backend-node';
import { Metrics, startMetricsServer } from '@angarika/backend-metrics';
import { upgradeWebSockets } from '@angarika/backend-node-ws';
import { SmtpMail } from '@angarika/backend-mail';
import { SqliteStorage } from '@angarika/backend-storage-sqlite';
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

const dataDirectory =
  process.env.DEMO_DATA_DIR ?? fileURLToPath(new URL('../.data/', import.meta.url));
mkdirSync(dataDirectory, { recursive: true });
const storage = new SqliteStorage({ path: join(dataDirectory, 'demo.sqlite') });

const contactLimit = Number(process.env.CONTACT_LIMIT ?? '5');
if (!Number.isSafeInteger(contactLimit) || contactLimit <= 0) {
  throw new Error('CONTACT_LIMIT должен быть положительным целым');
}

const metrics = new Metrics();
const metricsServer = startMetricsServer(metrics, Number(process.env.METRICS_PORT ?? 9465));

const app = createDemoApp({
  storage,
  ...(mail === undefined ? {} : { mail }),
  ...(process.env.CONTACT_TO === undefined ? {} : { contactTo: process.env.CONTACT_TO }),
  contactLimit,
  logger: stderrLogger(),
  metrics,
});

const handle = listen(app, {
  port: Number(process.env.PORT ?? 8790),
  host: process.env.HOST ?? '127.0.0.1',
  shutdownTimeout: 5000,
  trustedProxies: (process.env.TRUSTED_PROXIES ?? '127.0.0.1')
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value !== ''),
  health: {
    readyCheck: async () => {
      await storage.get('__readiness__');
      return true;
    },
  },
  upgrade: upgradeWebSockets(app),
});

await handle.ready();
console.log(`demo: http://127.0.0.1:${String(handle.port)}`);
console.log(
  mail === undefined ? 'mail: disabled (SMTP_HOST/SMTP_FROM не заданы)' : 'mail: smtp relay',
);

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

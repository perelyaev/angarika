import { serve, stderrLogger } from '@angarika/node';
import { Metrics, startMetricsServer } from '@angarika/metrics';
import { websocket } from '@angarika/websocket';
import { SmtpMail } from '@angarika/mail';
import { createMemoryStorage } from '@angarika/storage';
import { createDemoApp } from './app.js';
import { createDemoBillingRuntime, mountDemoBilling } from './billing.js';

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

// Демо: данные в памяти, при рестарте теряются (персистентности в MVP нет).
const storage = createMemoryStorage();

const contactLimit = Number(process.env.CONTACT_LIMIT ?? '5');
if (!Number.isSafeInteger(contactLimit) || contactLimit <= 0) {
  throw new Error('CONTACT_LIMIT должен быть положительным целым');
}

const metrics = new Metrics(process.env.APP_VERSION ?? '0.0.0');
const metricsServer = startMetricsServer(metrics, Number(process.env.METRICS_PORT ?? 9465));

const app = createDemoApp({
  storage,
  ...(mail === undefined ? {} : { mail }),
  ...(process.env.CONTACT_TO === undefined ? {} : { contactTo: process.env.CONTACT_TO }),
  contactLimit,
  logger: stderrLogger(),
  metrics,
});

const billingRuntime = await createDemoBillingRuntime({
  billingPath: process.env.BILLING_DB ?? '.data/billing.sqlite',
  queuePath: process.env.BILLING_QUEUE_DB ?? '.data/billing-queue.sqlite',
});
mountDemoBilling(app, billingRuntime);

const handle = serve(app, {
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
  ...websocket(app),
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
  await billingRuntime.close();
  await metricsServer.close();
  process.exit(0);
};
process.on('SIGTERM', () => void stop());
process.on('SIGINT', () => void stop());

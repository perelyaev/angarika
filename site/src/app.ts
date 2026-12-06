import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { createApp, HttpError, type LoggerPort, type MailPort } from '@angarika/backend-core';
import type { RequestMetricsPort } from '@angarika/backend-core';
import { createMemoryRateLimit, rateLimit } from '@angarika/backend-rate-limit';
import { serveStatic } from '@angarika/backend-static';

const ROOT = fileURLToPath(new URL('../static', import.meta.url));

const Contact = z.object({
  name: z.string().min(1).max(80),
  email: z.email().max(120),
  message: z.string().min(1).max(2000),
  /** Honeypot: заполненное поле получает фейковый успех. */
  website: z.string().optional(),
});

const ContactResponse = z.object({ ok: z.literal(true) });

export interface SiteOptions {
  /** Транспорт писем; без него /contact отвечает 503. */
  mail?: MailPort;
  /** Куда шлём письма с лендинга (по умолчанию info@). */
  contactTo?: string;
  /** Лимит сообщений с одного IP за окно. */
  contactLimit?: number;
  /** Логгер приложения; в проде — stderrLogger. */
  logger?: LoggerPort;
  /** Метрики запросов; включаются транспортом/приложением. */
  metrics?: RequestMetricsPort;
}

/**
 * Сайт на самом Angarika: страницы и ассеты — через file-router.
 * HTML — no-cache (дефолт), хешированные ассеты — immutable.
 */
export function createSiteApp(options: SiteOptions = {}): ReturnType<typeof createApp> {
  const contactLimit = options.contactLimit ?? 5;
  const contactWindowMs = 60 * 60 * 1000;
  const limiter = createMemoryRateLimit();

  return (
    createApp({
      ...(options.logger === undefined ? {} : { logger: options.logger }),
      ...(options.metrics === undefined ? {} : { metrics: options.metrics }),
    })
      .use(
        rateLimit(limiter, {
          limit: contactLimit,
          windowMs: contactWindowMs,
          when: (ctx) => ctx.method === 'POST' && ctx.path === '/contact',
        }),
      )
      // Healthcheck для reverse proxy/мониторинга: без guards, без статики.
      .get('/healthz', () => ({ ok: true }))
      .post('/contact', {
        body: Contact,
        response: ContactResponse,
        errors: ['validation_error', 'too_many_requests'],
        handler: async (ctx) => {
          if (ctx.body.website !== undefined && ctx.body.website !== '') {
            options.metrics?.recordContact?.('honeypot');
            return { ok: true } as const;
          }

          if (options.mail === undefined) {
            throw new HttpError(503, 'Почта не настроена', { code: 'internal_error' });
          }

          const { name, email, message } = ctx.body;

          try {
            await options.mail.send({
              to: options.contactTo ?? 'info@angarika.ru',
              replyTo: email,
              subject: `Contact form: ${name}`,
              text: `От: ${name} <${email}>\n\n${message}`,
            });
          } catch {
            options.metrics?.recordContact?.('error');
            throw new HttpError(502, 'Не удалось отправить сообщение', {
              code: 'internal_error',
            });
          }

          options.metrics?.recordContact?.('sent');
          return { ok: true } as const;
        },
      })
      .get(
        '/assets/*',
        serveStatic({
          root: join(ROOT, 'assets'),
          cacheControl: 'public, max-age=31536000, immutable',
        }),
      )
      .get('/*', serveStatic({ root: ROOT }))
  );
}

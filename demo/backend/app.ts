import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  createApp,
  requireAuth,
  HttpError,
  type LoggerPort,
  type MailPort,
  type StoragePort,
} from '@angarika/backend-core';
import { createHub } from '@angarika/backend-hub';
import { createMemoryRateLimit, rateLimit } from '@angarika/backend-rate-limit';
import { serveStatic } from '@angarika/backend-static';

/**
 * Одна схема — шесть артефактов: HTTP API, OpenAPI, MCP tools, клиент,
 * WS-подписки, статика. Менять только через регенерацию.
 */

const User = z.object({
  id: z.number().int(),
  name: z.string(),
  role: z.enum(['admin', 'member']),
  nickname: z.string().nullable().optional(),
});

const CreateUser = z.object({
  name: z.string().min(1),
  role: z.enum(['admin', 'member']),
  nickname: z.string().nullable().optional(),
});

const ListQuery = z.object({
  page: z.number().int().optional(),
  sort: z.enum(['asc', 'desc']).optional(),
});

const ChatInbound = z.object({ text: z.string() });
const ChatOutbound = z.object({ from: z.string(), text: z.string() });

const Contact = z.object({
  name: z.string().min(1).max(80),
  email: z.email().max(120),
  message: z.string().min(1).max(2000),
  /** Honeypot: скрытое поле должно остаться пустым; заполненное — фейковый успех. */
  website: z.string().optional(),
});

const ContactResponse = z.object({ ok: z.literal(true) });

export interface DemoOptions {
  /** Для тестов и реального деплоя: транспорт подставляет приложение. */
  mail?: MailPort;
  /** Куда шлём контактные письма (по умолчанию info@). */
  contactTo?: string;
  /** Лимит сообщений с одного IP за окно (по умолчанию 5 в час). */
  contactLimit?: number;
  /** Хранилище отправок; в проде — SQLite, в тестах можно memory. */
  storage?: StoragePort;
  /** Логгер приложения; в проде — stderrLogger. */
  logger?: LoggerPort;
  /** Метрики запросов. */
  metrics?: import('@angarika/backend-core').RequestMetricsPort;
}

export const DEMO_TOKEN = 'demo-token';

const PUBLIC_ROOT = fileURLToPath(new URL('./public', import.meta.url));

export function createDemoApp(options: DemoOptions = {}): ReturnType<typeof createApp> {
  const users = new Map<number, z.infer<typeof User>>();
  const hub = createHub();
  let nextId = 1;

  const contactLimit = options.contactLimit ?? 5;
  const contactWindowMs = 60 * 60 * 1000;
  const limiter = createMemoryRateLimit();

  return createApp({
    ...(options.logger === undefined ? {} : { logger: options.logger }),
    ...(options.metrics === undefined ? {} : { metrics: options.metrics }),
    auth: {
      verify(token) {
        return token === DEMO_TOKEN ? { id: 'demo', roles: ['admin'] } : null;
      },
    },
  })
    .use(
      rateLimit(limiter, {
        limit: contactLimit,
        windowMs: contactWindowMs,
        when: (ctx) => ctx.method === 'POST' && ctx.path === '/contact',
      }),
    )
    .get('/users', {
      query: ListQuery,
      response: z.array(User),
      errors: ['too_many_requests'],
      handler: () => [...users.values()],
    })
    .get('/users/:id', {
      response: User,
      errors: ['not_found'],
      handler: (ctx) => {
        const user = users.get(Number(ctx.params.id));
        if (user === undefined) {
          throw new HttpError(404, 'Пользователь не найден', { code: 'not_found' });
        }
        return user;
      },
    })
    .post('/users', {
      body: CreateUser,
      response: User,
      errors: ['conflict', 'validation_error'],
      guards: [requireAuth()],
      handler: (ctx) => {
        const user: z.infer<typeof User> = { id: nextId, ...ctx.body };
        nextId += 1;
        users.set(user.id, user);
        return user;
      },
    })
    .post('/contact', {
      body: Contact,
      response: ContactResponse,
      errors: ['validation_error', 'too_many_requests'],
      handler: async (ctx) => {
        // Боту отвечаем как успеху: 400 выдаёт найденный honeypot.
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

        // Письмо уже ушло: считаем sent до записи в storage, иначе ошибка
        // хранилища потеряет факт отправки.
        options.metrics?.recordContact?.('sent');

        if (options.storage !== undefined) {
          await options.storage.set(`contact:${String(Date.now())}:${randomUUID()}`, {
            name,
            email,
            message,
            receivedAt: new Date().toISOString(),
          });
        }

        return { ok: true } as const;
      },
    })
    .ws('/chat', {
      messages: { inbound: ChatInbound, outbound: ChatOutbound },
      handler: (socket) => {
        hub.join('chat', socket);
        socket.onMessage((data) => {
          const message = ChatInbound.parse(JSON.parse(String(data)));
          hub.broadcast('chat', JSON.stringify({ from: 'demo', text: message.text }));
        });
      },
    })
    .get('/assets/*', serveStatic({ root: PUBLIC_ROOT }))
    .get('/*', serveStatic({ root: PUBLIC_ROOT }));
}

import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { createApp, requireAuth, HttpError } from '@angarika/backend-core';
import { createHub } from '@angarika/backend-hub';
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

export const DEMO_TOKEN = 'demo-token';

export function createDemoApp(): ReturnType<typeof createApp> {
  const users = new Map<number, z.infer<typeof User>>();
  const hub = createHub();
  let nextId = 1;

  return createApp({
    auth: {
      verify(token) {
        return token === DEMO_TOKEN ? { id: 'demo', roles: ['admin'] } : null;
      },
    },
  })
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
    .get('/assets/*', serveStatic({ root: fileURLToPath(new URL('./public', import.meta.url)) }));
}

import { createApp } from '@angarika/core';
import { z } from 'zod';

/**
 * Одно приложение — два интерфейса: HTTP для людей и MCP для агентов.
 *
 * Маршруты описаны один раз; `@angarika/mcp` превращает их в инструменты,
 * `@angarika/openapi` — в спецификацию, `@angarika/client` — в типизированный
 * клиент. Ничего не дублируется вручную.
 */

const Note = z.object({
  id: z.string(),
  text: z.string(),
  createdAt: z.number().int(),
});

const notes = new Map<string, { id: string; text: string; createdAt: number }>();

export const app = createApp()
  .get('/health', () => ({ ok: true }))

  .get('/notes', {
    description: 'Список заметок, новые первыми',
    response: z.object({ items: z.array(Note) }),
    handler: () => ({
      items: [...notes.values()].sort((left, right) => right.createdAt - left.createdAt),
    }),
  })

  .post('/notes', {
    description: 'Создать заметку',
    body: z.object({ text: z.string().min(1).max(500) }),
    response: Note,
    handler: (ctx) => {
      const note = { id: crypto.randomUUID(), text: ctx.body.text, createdAt: Date.now() };
      notes.set(note.id, note);
      return note;
    },
  })

  .get('/notes/:id', {
    description: 'Заметка по id',
    handler: (ctx) => {
      const note = notes.get(ctx.params.id);
      if (note === undefined) throw new Error('Заметка не найдена');
      return note;
    },
  })

  .delete('/notes/:id', {
    description: 'Удалить заметку',
    handler: (ctx) => ({ deleted: notes.delete(ctx.params.id) }),
  });

export default app;

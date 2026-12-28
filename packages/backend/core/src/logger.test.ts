import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import type { LogFields, LoggerPort, LogLevel } from './logger.js';
import type { StandardSchemaV1 } from './schema.js';

interface Entry {
  level: LogLevel;
  message: string;
  fields?: LogFields;
}

function memoryLogger(): { logger: LoggerPort; entries: Entry[] } {
  const entries: Entry[] = [];
  const add =
    (level: LogLevel) =>
    (message: string, fields?: LogFields): void => {
      entries.push({ level, message, ...(fields === undefined ? {} : { fields }) });
    };

  return {
    entries,
    logger: { debug: add('debug'), info: add('info'), warn: add('warn'), error: add('error') },
  };
}

const echoSchema: StandardSchemaV1<unknown, unknown> = {
  '~standard': { version: 1, vendor: 'test', validate: (value) => ({ value }) },
};

describe('логирование запросов', () => {
  it('200 — одна info-запись с полным набором полей', async () => {
    const { logger, entries } = memoryLogger();
    const app = createApp({ logger }).get('/ok', () => 'ok');

    await app.fetch(new Request('http://localhost/ok'));

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      level: 'info',
      message: 'request',
      fields: { method: 'GET', path: '/ok', status: 200, channel: 'http' },
    });
    expect(entries[0]?.fields?.requestId).toBeTruthy();
    expect(typeof entries[0]?.fields?.durationMs).toBe('number');
  });

  it('404 — warn, 500 — error со стеком', async () => {
    const { logger, entries } = memoryLogger();
    const app = createApp({ logger });
    app.get('/boom', () => {
      throw new Error('секрет');
    });

    await app.fetch(new Request('http://localhost/missing'));
    await app.fetch(new Request('http://localhost/boom'));

    expect(entries[0]?.level).toBe('warn');
    expect(entries[0]?.fields?.status).toBe(404);
    expect(entries[0]?.fields?.stack).toBeUndefined();
    expect(entries[1]?.level).toBe('error');
    expect(entries[1]?.fields?.error).toBe('секрет');
    expect(typeof entries[1]?.fields?.stack).toBe('string');
  });

  it('channel из handle(): mcp виден в записи', async () => {
    const { logger, entries } = memoryLogger();
    const app = createApp({ logger }).get('/ok', () => 'ok');

    await app.handle(new Request('http://localhost/ok'), { channel: 'mcp' });

    expect(entries[0]?.fields?.channel).toBe('mcp');
  });

  it('приватность: в записях нет заголовков, токенов и тел', async () => {
    const { logger, entries } = memoryLogger();
    const app = createApp({ logger }).post('/echo', {
      body: echoSchema,
      handler: (ctx) => ctx.body,
    });

    await app.fetch(
      new Request('http://localhost/echo', {
        method: 'POST',
        headers: {
          authorization: 'Bearer super-secret-token',
          'content-type': 'application/json',
        },
        body: '{"password":"hunter2"}',
      }),
    );

    const serialized = JSON.stringify(entries);

    expect(serialized).not.toContain('super-secret-token');
    expect(serialized).not.toContain('hunter2');
    expect(serialized).not.toContain('authorization');
    expect(serialized).not.toContain('headers');

    const keys = Object.keys(entries[0]?.fields ?? {});
    expect(keys).toEqual(
      expect.arrayContaining(['method', 'path', 'status', 'durationMs', 'requestId', 'channel']),
    );
  });

  it('по умолчанию (nullLogger) ядро молчит и не падает', async () => {
    const app = createApp().get('/ok', () => 'ok');

    const response = await app.fetch(new Request('http://localhost/ok'));

    expect(response.status).toBe(200);
  });
});

import { describe, expect, it } from 'vitest';
import type { MailMessage, MailPort } from '@angarika/backend-core';
import { listen } from '@angarika/backend-node';
import { createSiteApp } from './app.js';

function contactRequest(body: unknown, ip = '203.0.113.20', forwarded = ip): Request {
  const request = new Request('http://localhost/contact', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': forwarded,
    },
    body: JSON.stringify(body),
  });

  // Транспорт выставляет ctx.ip; XFF — только то, что видит клиент.
  Object.defineProperty(request, 'ip', { value: ip, enumerable: false });
  return request;
}

function mailCollector(): { port: MailPort; sent: MailMessage[] } {
  const sent: MailMessage[] = [];
  return {
    sent,
    port: {
      send(message: MailMessage): Promise<void> {
        sent.push(message);
        return Promise.resolve();
      },
    },
  };
}

const valid = {
  name: 'Алиса',
  email: 'alice@example.com',
  message: 'Здравствуйте',
  website: '',
};

describe('POST /contact на лендинге', () => {
  it('валидирует email — 400 без письма', async () => {
    const { port, sent } = mailCollector();
    const app = createSiteApp({ mail: port });

    const response = await app.fetch(contactRequest({ ...valid, email: 'bad' }));

    expect(response.status).toBe(400);
    expect(sent).toHaveLength(0);
  });

  it('шлёт письмо в info@ с replyTo посетителя', async () => {
    const { port, sent } = mailCollector();
    const app = createSiteApp({ mail: port });

    const response = await app.fetch(contactRequest(valid));

    expect(response.status).toBe(200);
    expect(sent[0]).toMatchObject({
      to: 'info@angarika.ru',
      replyTo: 'alice@example.com',
      subject: 'Contact form: Алиса',
    });
  });

  it('honeypot — фейковый 200 без письма', async () => {
    const { port, sent } = mailCollector();
    const app = createSiteApp({ mail: port });

    const response = await app.fetch(contactRequest({ ...valid, website: 'bot' }));

    expect(response.status).toBe(200);
    expect(sent).toHaveLength(0);
  });

  it('без mail-порта — 503', async () => {
    const app = createSiteApp();
    const response = await app.fetch(contactRequest(valid));

    expect(response.status).toBe(503);
  });

  it('rate limit по IP — 429', async () => {
    const { port } = mailCollector();
    const app = createSiteApp({ mail: port, contactLimit: 2 });

    expect((await app.fetch(contactRequest(valid))).status).toBe(200);
    expect((await app.fetch(contactRequest(valid))).status).toBe(200);
    expect((await app.fetch(contactRequest(valid))).status).toBe(429);
  });

  it('подмена X-Forwarded-For не обходит лимит: ключ — ctx.ip', async () => {
    const { port, sent } = mailCollector();
    const app = createSiteApp({ mail: port, contactLimit: 1 });

    const first = await app.fetch(contactRequest(valid, '203.0.113.50', '198.51.100.1'));
    const second = await app.fetch(contactRequest(valid, '203.0.113.50', '198.51.100.2'));

    expect(first.status).toBe(200);
    expect(second.status).toBe(429);
    expect(sent).toHaveLength(1);
  });

  it('429 пишется в лог уровнем warn — из него строится алерт', async () => {
    const { port } = mailCollector();
    const entries: { level: string; fields?: Record<string, unknown> }[] = [];
    const logger = {
      debug: () => undefined,
      info: () => undefined,
      warn: (_message: string, fields?: Record<string, unknown>) => {
        entries.push({ level: 'warn', ...(fields === undefined ? {} : { fields }) });
      },
      error: () => undefined,
    };
    const app = createSiteApp({ mail: port, contactLimit: 1, logger });

    await app.fetch(contactRequest(valid));
    await app.fetch(contactRequest(valid));

    expect(entries.some((entry) => entry.fields?.status === 429)).toBe(true);
  });

  it('E2E через реальный listen: trusted proxy игнорирует подделанный XFF', async () => {
    const { port } = mailCollector();
    const app = createSiteApp({ mail: port, contactLimit: 1 });
    const handle = listen(app, {
      port: 0,
      host: '127.0.0.1',
      trustedProxies: ['127.0.0.1'],
    });

    try {
      await handle.ready();
      const url = `http://127.0.0.1:${String(handle.port)}/contact`;
      const request = (forwarded: string): Promise<Response> =>
        fetch(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-forwarded-for': forwarded,
          },
          body: JSON.stringify(valid),
        });

      // Так выглядит цепочка от nginx: подделанный левый хвост + реальный IP справа.
      expect((await request('198.51.100.10, 203.0.113.5')).status).toBe(200);
      expect((await request('198.51.100.11, 203.0.113.5')).status).toBe(429);
    } finally {
      await handle.shutdown();
    }
  });
});

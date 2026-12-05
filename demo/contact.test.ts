import { describe, expect, it } from 'vitest';
import type { MailMessage, MailPort } from '@angarika/backend-core';
import { createDemoApp } from './backend/app.js';

function contactRequest(body: unknown, ip = '203.0.113.10'): Request {
  return new Request('http://localhost/contact', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': ip,
    },
    body: JSON.stringify(body),
  });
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

describe('POST /contact', () => {
  it('валидирует email и лимиты — 400 без вызова почты', async () => {
    const { port, sent } = mailCollector();
    const app = createDemoApp({ mail: port });

    const response = await app.fetch(contactRequest({ ...valid, email: 'not-an-email' }));
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(400);
    expect(body).toMatchObject({ ok: false, code: 'validation_error' });
    expect(sent).toHaveLength(0);
  });

  it('шлёт письмо с replyTo посетителя', async () => {
    const { port, sent } = mailCollector();
    const app = createDemoApp({ mail: port });

    const response = await app.fetch(contactRequest(valid));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      to: 'info@angarika.ru',
      replyTo: 'alice@example.com',
      subject: 'Contact form: Алиса',
    });
    expect(sent[0]?.text).toContain('Здравствуйте');
  });

  it('honeypot с текстом — фейковый 200 без письма', async () => {
    const { port, sent } = mailCollector();
    const app = createDemoApp({ mail: port });

    const response = await app.fetch(contactRequest({ ...valid, website: 'spam' }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(sent).toHaveLength(0);
  });

  it('без mail-порта — 503, а не 500', async () => {
    const app = createDemoApp();
    const response = await app.fetch(contactRequest(valid));

    expect(response.status).toBe(503);
  });

  it('rate limit по IP — 429 после лимита', async () => {
    const { port } = mailCollector();
    const app = createDemoApp({ mail: port, contactLimit: 2 });

    const first = await app.fetch(contactRequest(valid));
    const second = await app.fetch(contactRequest(valid));
    const third = await app.fetch(contactRequest(valid));

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(third.status).toBe(429);
  });
});

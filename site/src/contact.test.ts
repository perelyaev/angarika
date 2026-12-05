import { describe, expect, it } from 'vitest';
import type { MailMessage, MailPort } from '@angarika/backend-core';
import { createSiteApp } from './app.js';

function contactRequest(body: unknown, ip = '203.0.113.20'): Request {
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
});

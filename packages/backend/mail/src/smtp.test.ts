import { createServer, type Server, type Socket } from 'node:net';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSecureContext, TLSSocket } from 'node:tls';
import { afterEach, describe, expect, it } from 'vitest';
import { describeMailContract, type MailMessageLike } from '@angarika/testing';
import { SmtpError, SmtpMail } from './smtp.js';

interface FakeSmtp {
  port: number;
  messages: string[];
  commands: string[];
  activeSockets(): number;
  close(): Promise<void>;
}

interface FakeOptions {
  rcptCode?: number;
  eightBit?: boolean;
  greeting?: string;
  size?: number | null;
}

async function fakeSmtp(options: FakeOptions = {}): Promise<FakeSmtp> {
  const messages: string[] = [];
  const commands: string[] = [];
  const sockets = new Set<Socket>();

  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.setEncoding('utf8');
    socket.write(options.greeting ?? '220 fake ESMTP\r\n');

    let buffer = '';
    let inData = false;
    let current: string[] = [];

    socket.on('data', (chunk: string) => {
      buffer += chunk;

      for (;;) {
        const index = buffer.indexOf('\r\n');
        if (index === -1) return;

        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);

        if (inData) {
          if (line === '.') {
            messages.push(current.join('\r\n'));
            current = [];
            inData = false;
            socket.write('250 2.0.0 queued\r\n');
          } else {
            current.push(line);
          }
          continue;
        }

        commands.push(line);
        const upper = line.toUpperCase();

        if (upper.startsWith('EHLO')) {
          const lines = [
            '250-fake',
            '250-AUTH PLAIN LOGIN',
            ...(options.eightBit === false ? [] : ['250-8BITMIME']),
            ...(options.size === null ? [] : [`250 SIZE ${String(options.size ?? 1000000)}`]),
          ];
          // Последняя строка многострочного ответа — с пробелом, иначе клиент
          // ждёт продолжения (актуально для сервера без SIZE).
          const last = lines.length - 1;
          lines[last] = (lines[last] ?? '').replace(/^250-/u, '250 ');
          socket.write(`${lines.join('\r\n')}\r\n`);
          continue;
        }

        if (upper.startsWith('AUTH PLAIN')) {
          socket.write('235 2.7.0 ok\r\n');
          continue;
        }

        if (upper.startsWith('MAIL FROM')) {
          socket.write('250 2.1.0 ok\r\n');
          continue;
        }

        if (upper.startsWith('RCPT TO')) {
          const code = options.rcptCode ?? 250;
          socket.write(`${String(code)} test\r\n`);
          continue;
        }

        if (upper === 'DATA') {
          inData = true;
          socket.write('354 end with .\r\n');
          continue;
        }

        if (upper === 'QUIT') {
          socket.write('221 bye\r\n');
          socket.end();
          continue;
        }

        socket.write('500 unknown\r\n');
      }
    });

    socket.on('close', () => sockets.delete(socket));
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });

  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;

  return {
    port,
    messages,
    commands,
    activeSockets: () => sockets.size,
    async close(): Promise<void> {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}

const servers: FakeSmtp[] = [];

/** Минимальный STARTTLS-сервер: 220 → EHLO → STARTTLS → EHLO → AUTH → DATA. */
async function fakeStartTlsSmtp(): Promise<{
  port: number;
  commands: string[];
  messages: string[];
  close(): Promise<void>;
}> {
  const key = readFileSync(join(import.meta.dirname, 'fixtures', 'key.pem'));
  const cert = readFileSync(join(import.meta.dirname, 'fixtures', 'cert.pem'));
  const context = createSecureContext({ key, cert, passphrase: 'test' });
  const commands: string[] = [];
  const messages: string[] = [];
  const sockets = new Set<Socket>();

  const server: Server = createServer((socket) => {
    sockets.add(socket);
    let current: Socket = socket;
    let buffer = '';
    let inData = false;
    let currentMessage: string[] = [];

    const onData = (chunk: string): void => {
      buffer += chunk;

      for (;;) {
        const index = buffer.indexOf('\r\n');
        if (index === -1) return;
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);

        if (inData) {
          if (line === '.') {
            messages.push(currentMessage.join('\r\n'));
            currentMessage = [];
            inData = false;
            current.write('250 queued\r\n');
          } else {
            currentMessage.push(line);
          }
          continue;
        }

        commands.push(line);
        const upper = line.toUpperCase();

        if (upper.startsWith('EHLO')) {
          current.write(
            current === socket
              ? '250-fake\r\n250-STARTTLS\r\n250 AUTH PLAIN\r\n'
              : '250-fake\r\n250 AUTH PLAIN\r\n',
          );
          continue;
        }

        if (upper === 'STARTTLS') {
          current.write('220 go\r\n');
          current.removeListener('data', onData);
          const secure = new TLSSocket(current, { isServer: true, secureContext: context });
          current = secure;
          secure.setEncoding('utf8');
          secure.on('data', onData);
          continue;
        }

        if (upper.startsWith('AUTH PLAIN')) {
          current.write('235 ok\r\n');
          continue;
        }

        if (upper.startsWith('MAIL FROM')) {
          current.write('250 ok\r\n');
          continue;
        }

        if (upper.startsWith('RCPT TO')) {
          current.write('250 ok\r\n');
          continue;
        }

        if (upper === 'DATA') {
          inData = true;
          current.write('354 go\r\n');
          continue;
        }

        if (upper === 'QUIT') {
          current.write('221 bye\r\n');
          current.end();
        }
      }
    };

    socket.setEncoding('utf8');
    socket.write('220 fake\r\n');
    socket.on('data', onData);
    socket.on('close', () => sockets.delete(socket));
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;

  return {
    port,
    commands,
    messages,
    async close(): Promise<void> {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

function mailFor(server: FakeSmtp): SmtpMail {
  return new SmtpMail({
    host: '127.0.0.1',
    port: server.port,
    from: 'info@angarika.ru',
    user: 'info',
    pass: 'secret',
    requireTls: false,
    onWarning: () => {
      /* тесты не засоряют stderr */
    },
  });
}

function subjectOf(raw: string): string {
  const headerBlock = raw.split('\r\n\r\n')[0] ?? '';
  const lines = headerBlock.split('\r\n');
  const start = lines.findIndex((line) => line.startsWith('Subject: '));
  if (start === -1) throw new Error('нет Subject');

  const values = [lines[start]?.slice('Subject: '.length) ?? ''];

  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (!line.startsWith(' ')) break;
    values.push(line.slice(1));
  }

  const value = values.join(' ');
  const words = value.match(/=\?UTF-8\?B\?[^?]+\?=/gu);

  if (words === null) return value;

  return words
    .map((word) => Buffer.from(word.slice('=?UTF-8?B?'.length, -2), 'base64').toString('utf8'))
    .join('');
}

describe('SmtpMail', () => {
  it('кодирует Subject и делает dot-stuffing', async () => {
    const server = await fakeSmtp();
    servers.push(server);

    const mail = mailFor(server);
    await mail.send({
      to: 'user@example.com',
      subject: 'Привет',
      text: '.точка\nвторая',
    });

    const raw = server.messages[0] ?? '';
    const subject = /Subject: =\?UTF-8\?B\?([^?]+)\?=/u.exec(raw);

    expect(subject).not.toBeNull();
    expect(Buffer.from(subject?.[1] ?? '', 'base64').toString('utf8')).toBe('Привет');
    expect(raw).toContain('\r\n..точка');
    expect(server.commands.some((line) => line.startsWith('AUTH PLAIN'))).toBe(true);
    expect(
      server.commands.some(
        (line) => line.startsWith('MAIL FROM') && line.includes('BODY=8BITMIME'),
      ),
    ).toBe(true);
  });

  it('SIZE: превышение лимита сервера — ошибка до DATA', async () => {
    const server = await fakeSmtp({ size: 100 });
    servers.push(server);

    const error: unknown = await mailFor(server)
      .send({ to: 'user@example.com', subject: 'big', text: 'x'.repeat(300) })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(SmtpError);
    expect((error as Error).message).toContain('лимита сервера 100 байт');
    expect(server.commands.some((line) => line.startsWith('MAIL FROM'))).toBe(false);
    expect(server.commands.some((line) => line === 'DATA')).toBe(false);
  });

  it('длинная кириллическая тема складывается и декодируется', async () => {
    const server = await fakeSmtp();
    servers.push(server);
    // Защищает: encoded-word режется между code points/словами, а не посреди
    // base64-последовательности; получатель собирает исходный Subject.
    const subject = 'Привет, это длинная тема письма с кириллицей '.repeat(5).trim();

    await mailFor(server).send({ to: 'user@example.com', subject, text: 'x' });

    const raw = server.messages[0] ?? '';
    expect(subjectOf(raw)).toBe(subject);
    expect(raw).not.toContain(subject);
    expect(raw).toContain('\r\n =?UTF-8?B?');
  });

  it('длинная ASCII-тема складывается по 78 байт', async () => {
    const server = await fakeSmtp();
    servers.push(server);
    const subject = `${'a'.repeat(50)} ${'b'.repeat(50)}`;

    await mailFor(server).send({ to: 'user@example.com', subject, text: 'x' });

    const raw = server.messages[0] ?? '';
    expect(subjectOf(raw)).toBe(subject);
    expect(raw).toContain('\r\n ');
  });

  it('requireTls:false + AUTH даёт предупреждение', async () => {
    const server = await fakeSmtp();
    servers.push(server);
    const warnings: string[] = [];
    const mail = new SmtpMail({
      host: '127.0.0.1',
      port: server.port,
      from: 'info@angarika.ru',
      user: 'info',
      pass: 'secret',
      requireTls: false,
      onWarning: (message) => warnings.push(message),
    });

    await mail.send({ to: 'user@example.com', subject: 'x', text: 'y' });

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('AUTH PLAIN уйдёт в открытом виде');
  });

  it('STARTTLS: AUTH и DATA идут после TLS-апгрейда', async () => {
    const server = await fakeStartTlsSmtp();
    const mail = new SmtpMail({
      host: '127.0.0.1',
      port: server.port,
      from: 'info@angarika.ru',
      user: 'info',
      pass: 'secret',
      tlsRejectUnauthorized: false,
    });

    try {
      await mail.send({ to: 'user@example.com', subject: 'tls', text: 'secret' });

      expect(server.commands).toContain('STARTTLS');
      expect(server.commands.some((line) => line.startsWith('AUTH PLAIN'))).toBe(true);
      expect(server.messages).toHaveLength(1);
    } finally {
      await server.close();
    }
  });

  it('SIZE не объявлен — проверка пропускается', async () => {
    const server = await fakeSmtp({ size: null });
    servers.push(server);

    await mailFor(server).send({ to: 'user@example.com', subject: 'x', text: 'y' });

    expect(server.messages).toHaveLength(1);
    expect(server.commands.some((line) => line === 'DATA')).toBe(true);
  });

  it('без STARTTLS дефолт requireTls:true отказывает до MAIL FROM', async () => {
    const server = await fakeSmtp();
    servers.push(server);
    const mail = new SmtpMail({
      host: '127.0.0.1',
      port: server.port,
      from: 'info@angarika.ru',
      user: 'info',
      pass: 'secret',
      onWarning: () => {
        /* предупреждение не ожидается: падаем раньше AUTH */
      },
    });

    const error: unknown = await mail
      .send({ to: 'user@example.com', subject: 'x', text: 'y' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(SmtpError);
    expect((error as Error).message).toContain('не предлагает STARTTLS');
    expect(server.commands.some((line) => line.startsWith('MAIL FROM'))).toBe(false);
    expect(server.commands.some((line) => line === 'DATA')).toBe(false);
  });

  it('5xx — постоянная ошибка', async () => {
    const server = await fakeSmtp({ rcptCode: 550 });
    servers.push(server);

    const mail = mailFor(server);
    const error: unknown = await mail
      .send({ to: 'user@example.com', subject: 'x', text: 'y' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(SmtpError);
    expect(error).toMatchObject({ code: 550, temporary: false });
  });

  it('4xx — временная ошибка', async () => {
    const server = await fakeSmtp({ rcptCode: 450 });
    servers.push(server);

    const mail = mailFor(server);
    const error: unknown = await mail
      .send({ to: 'user@example.com', subject: 'x', text: 'y' })
      .catch((caught: unknown) => caught);

    expect(error).toMatchObject({ code: 450, temporary: true });
  });

  it('без 8BITMIME тело уходит base64', async () => {
    const server = await fakeSmtp({ eightBit: false });
    servers.push(server);

    const mail = mailFor(server);
    await mail.send({ to: 'user@example.com', subject: 'hi', text: 'привет' });

    const raw = server.messages[0] ?? '';
    expect(raw).toContain('Content-Transfer-Encoding: base64');

    const body = raw.split('\r\n\r\n').slice(1).join('\r\n\r\n');
    expect(Buffer.from(body.replace(/\r\n/gu, ''), 'base64').toString('utf8')).toBe('привет');
  });

  it('replyTo попадает в заголовок Reply-To', async () => {
    const server = await fakeSmtp();
    servers.push(server);

    const mail = mailFor(server);
    await mail.send({
      to: 'info@angarika.ru',
      subject: 'contact',
      text: 'hello',
      replyTo: 'visitor@example.com',
    });

    expect(server.messages[0]).toContain('Reply-To: visitor@example.com');
  });

  it('ошибка приветствия закрывает SMTP-сокет', async () => {
    const server = await fakeSmtp({ greeting: '500 no smtp\r\n' });
    servers.push(server);

    await expect(
      mailFor(server).send({ to: 'user@example.com', subject: 'x', text: 'y' }),
    ).rejects.toThrow();

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(server.activeSockets()).toBe(0);
  });

  it('строка длиннее 998 байт — TypeError', async () => {
    const server = await fakeSmtp();
    servers.push(server);

    const mail = mailFor(server);
    await expect(
      mail.send({ to: 'user@example.com', subject: 'x', text: 'a'.repeat(999) }),
    ).rejects.toThrow(/998/u);
  });
});

describeMailContract('SmtpMail', async () => {
  const server = await fakeSmtp();
  const smtp = new SmtpMail({
    host: '127.0.0.1',
    port: server.port,
    from: 'info@angarika.ru',
    user: 'info',
    pass: 'secret',
    requireTls: false,
    onWarning: () => {
      /* тесты не засоряют stderr */
    },
  });
  const delivered: MailMessageLike[] = [];

  return {
    mail: {
      send: async (message: MailMessageLike): Promise<void> => {
        await smtp.send(message);
        delivered.push(message);
      },
    },
    received: () => delivered,
    close: () => server.close(),
  };
});

describe('SmtpMail: CRLF-инъекции', () => {
  it.each([
    ['to', { to: 'user@example.com\r\nRCPT TO:<evil@example.com>', subject: 'x', text: 'y' }],
    ['subject', { to: 'user@example.com', subject: 'x\r\nBcc: evil@example.com', text: 'y' }],
    [
      'replyTo',
      {
        to: 'user@example.com',
        subject: 'x',
        text: 'y',
        replyTo: 'a@example.com\r\nBcc: evil@example.com',
      },
    ],
  ])('отклоняет CRLF в %s', async (_field, message) => {
    const server = await fakeSmtp();
    servers.push(server);
    const mail = mailFor(server);
    await expect(mail.send(message as Parameters<typeof mail.send>[0])).rejects.toThrow(TypeError);
  });

  it('отклоняет CRLF в from', async () => {
    const server = await fakeSmtp();
    servers.push(server);
    const mail = new SmtpMail({
      host: '127.0.0.1',
      port: server.port,
      from: 'info@example.com\r\nRCPT TO:<evil@example.com>',
      requireTls: false,
      onWarning: () => undefined,
    });
    await expect(mail.send({ to: 'user@example.com', subject: 'x', text: 'y' })).rejects.toThrow(
      TypeError,
    );
  });
});

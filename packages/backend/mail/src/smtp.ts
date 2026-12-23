import { randomUUID } from 'node:crypto';
import { createConnection as netConnect, isIP, type Socket } from 'node:net';
import { hostname } from 'node:os';
import { createInterface, type Interface } from 'node:readline';
import { connect as tlsConnect, type TLSSocket } from 'node:tls';
import type { MailMessage, MailPort } from './port.js';

/**
 * SMTP-отправка через submission-релей (587/465), а не через MX.
 *
 * Контракт пакета: SmtpMail — клиент релея. Он не резолвит MX, не держит
 * очередь, не обрабатывает bounce'ы. Это работа Postfix/провайдера, который
 * принимает письмо по AUTH и дальше доставляет сам.
 */
export interface SmtpMailOptions {
  host: string;
  /** По умолчанию 587 (submission) или 465 при secure: true. */
  port?: number;
  /** Адрес отправителя: и заголовок From, и envelope-from. */
  from: string;
  user?: string;
  pass?: string;
  /** true — implicit TLS (465); false — STARTTLS (587). */
  secure?: boolean;
  /** Требовать STARTTLS (по умолчанию true); false — только для доверенной сети. */
  requireTls?: boolean;
  /** Предупреждение о небезопасном AUTH; по умолчанию process.emitWarning. */
  onWarning?: (message: string) => void;
  /** Для self-signed тестовых серверов; в проде не выключать. */
  tlsRejectUnauthorized?: boolean;
  timeoutMs?: number;
}

/** Ошибка SMTP: 4xx — временная, 5xx — постоянная, null — протокол. */
export class SmtpError extends Error {
  readonly code: number | null;
  readonly temporary: boolean;

  constructor(message: string, code: number | null, temporary: boolean) {
    super(message);
    this.name = 'SmtpError';
    this.code = code;
    this.temporary = temporary;
  }
}

interface SmtpReply {
  readonly code: number;
  readonly lines: readonly string[];
}

interface ReplyReader {
  next(): Promise<string>;
  close(): void;
}

interface Session {
  socket: Socket;
  reader: ReplyReader;
  capabilities: Set<string>;
  auth: string[];
  sizeLimit?: number;
}

function readerFor(socket: Socket): ReplyReader {
  const rl: Interface = createInterface({ input: socket, crlfDelay: Infinity });
  const iterator = rl[Symbol.asyncIterator]();

  return {
    async next(): Promise<string> {
      const result = await iterator.next();
      if (result.done) {
        throw new SmtpError('SMTP: соединение закрыто до ответа', null, true);
      }
      return result.value;
    },
    close(): void {
      rl.close();
    },
  };
}

async function readReply(reader: ReplyReader): Promise<SmtpReply> {
  const first = await reader.next();
  const match = /^(\d{3})([ -])(.*)$/u.exec(first);

  if (match === null) {
    throw new SmtpError(`SMTP: некорректный ответ «${first}»`, null, true);
  }

  const code = Number(match[1] ?? '');
  const lines: string[] = [match[3] ?? ''];
  let separator = match[2] ?? ' ';

  while (separator === '-') {
    const line = await reader.next();
    const next = /^(\d{3})([ -])(.*)$/u.exec(line);

    if (next === null || Number(next[1] ?? '') !== code) {
      throw new SmtpError(`SMTP: битый многострочный ответ «${line}»`, null, true);
    }

    lines.push(next[3] ?? '');
    separator = next[2] ?? ' ';
  }

  return { code, lines };
}

function expectCode(reply: SmtpReply, expected: number, action: string): void {
  if (reply.code === expected) return;

  throw new SmtpError(
    `SMTP ${action}: ${String(reply.code)} ${reply.lines.join(' ')}`,
    reply.code,
    reply.code >= 400 && reply.code < 500,
  );
}

async function command(socket: Socket, reader: ReplyReader, line: string): Promise<SmtpReply> {
  socket.write(`${line}\r\n`);
  return readReply(reader);
}

function connectNet(host: string, port: number, timeoutMs: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = netConnect({ host, port });
    socket.setTimeout(timeoutMs, () => {
      socket.destroy(new Error('SMTP: timeout'));
    });
    socket.once('connect', () => {
      resolve(socket);
    });
    socket.once('error', reject);
  });
}

function connectTls(
  host: string,
  port: number,
  timeoutMs: number,
  rejectUnauthorized: boolean,
): Promise<TLSSocket> {
  return new Promise((resolve, reject) => {
    const servername = serverNameOf(host);
    const socket = tlsConnect({
      host,
      port,
      ...(servername === undefined ? {} : { servername }),
      rejectUnauthorized,
    });
    socket.setTimeout(timeoutMs, () => {
      socket.destroy(new Error('SMTP: TLS timeout'));
    });
    socket.once('secureConnect', () => {
      resolve(socket);
    });
    socket.once('error', reject);
  });
}

function upgradeTls(
  socket: Socket,
  host: string,
  timeoutMs: number,
  rejectUnauthorized: boolean,
): Promise<TLSSocket> {
  return new Promise((resolve, reject) => {
    const servername = serverNameOf(host);
    const secured = tlsConnect({
      socket,
      ...(servername === undefined ? {} : { servername }),
      rejectUnauthorized,
    });
    secured.setTimeout(timeoutMs, () => {
      secured.destroy(new Error('SMTP: TLS timeout'));
    });
    secured.once('secureConnect', () => {
      resolve(secured);
    });
    secured.once('error', reject);
  });
}

/**
 * SNI для TLS: Node 26 отклоняет IP-адрес в `servername` (ERR_INVALID_ARG_VALUE).
 * Для IP SNI не нужен — проверка сертификата идёт по IP SAN.
 */
function serverNameOf(host: string): string | undefined {
  return isIP(host) === 0 ? host : undefined;
}

async function ehlo(
  socket: Socket,
  reader: ReplyReader,
): Promise<{ capabilities: Set<string>; auth: string[]; sizeLimit?: number }> {
  const reply = await command(socket, reader, `EHLO ${hostname()}`);
  expectCode(reply, 250, 'EHLO');

  const capabilities = new Set<string>();
  let auth: string[] = [];
  let sizeLimit: number | undefined;

  for (const line of reply.lines.slice(1)) {
    const parts = line.trim().split(/\s+/u);
    const key = parts[0]?.toUpperCase();

    if (key === undefined || key === '') continue;

    if (key === 'AUTH') {
      capabilities.add('AUTH');
      auth = parts.slice(1).map((item) => item.toUpperCase());
      continue;
    }

    if (key.startsWith('AUTH=')) {
      capabilities.add('AUTH');
      auth = [key.slice('AUTH='.length), ...parts.slice(1).map((item) => item.toUpperCase())];
      continue;
    }

    if (key === 'SIZE') {
      capabilities.add('SIZE');
      const limit = Number(parts[1]);

      if (Number.isSafeInteger(limit) && limit > 0) sizeLimit = limit;
      continue;
    }

    capabilities.add(key);
  }

  return { capabilities, auth, ...(sizeLimit === undefined ? {} : { sizeLimit }) };
}

async function openSession(options: SmtpMailOptions): Promise<Session> {
  const port = options.port ?? (options.secure === true ? 465 : 587);
  const timeoutMs = options.timeoutMs ?? 15_000;
  const secure = options.secure === true;
  const requireTls = options.requireTls ?? true;
  const rejectUnauthorized = options.tlsRejectUnauthorized !== false;

  let socket: Socket = secure
    ? await connectTls(options.host, port, timeoutMs, rejectUnauthorized)
    : await connectNet(options.host, port, timeoutMs);

  socket.setTimeout(timeoutMs, () => socket.destroy(new Error('SMTP: timeout')));
  let reader = readerFor(socket);

  try {
    expectCode(await readReply(reader), 220, 'приветствие');

    let { capabilities, auth, sizeLimit } = await ehlo(socket, reader);

    if (!secure && requireTls) {
      if (!capabilities.has('STARTTLS')) {
        throw new SmtpError('SMTP: сервер не предлагает STARTTLS', null, false);
      }

      expectCode(await command(socket, reader, 'STARTTLS'), 220, 'STARTTLS');
      reader.close();

      socket = await upgradeTls(socket, options.host, timeoutMs, rejectUnauthorized);
      reader = readerFor(socket);
      ({ capabilities, auth, sizeLimit } = await ehlo(socket, reader));
    }

    return {
      socket,
      reader,
      capabilities,
      auth,
      ...(sizeLimit === undefined ? {} : { sizeLimit }),
    };
  } catch (error) {
    // До возврата Session никто её не закроет: ошибка приветствия/EHLO/
    // STARTTLS не должна оставлять сокет и reader висеть.
    try {
      reader.close();
    } catch {
      // reader мог быть уже закрыт.
    }
    socket.destroy();
    throw error;
  }
}

async function authenticate(session: Session, user: string, pass: string): Promise<void> {
  if (!session.capabilities.has('AUTH')) {
    throw new SmtpError('SMTP: сервер не предлагает AUTH', null, false);
  }

  if (session.auth.includes('PLAIN')) {
    const token = Buffer.from(`\0${user}\0${pass}`, 'utf8').toString('base64');
    expectCode(await command(session.socket, session.reader, `AUTH PLAIN ${token}`), 235, 'AUTH');
    return;
  }

  if (session.auth.includes('LOGIN')) {
    expectCode(await command(session.socket, session.reader, 'AUTH LOGIN'), 334, 'AUTH LOGIN');
    expectCode(
      await command(session.socket, session.reader, Buffer.from(user, 'utf8').toString('base64')),
      334,
      'AUTH LOGIN user',
    );
    expectCode(
      await command(session.socket, session.reader, Buffer.from(pass, 'utf8').toString('base64')),
      235,
      'AUTH LOGIN pass',
    );
    return;
  }

  throw new SmtpError(
    `SMTP: неподдерживаемый AUTH (${session.auth.join(', ') || 'пусто'})`,
    null,
    false,
  );
}

function assertNoCrlf(value: string, field: string): void {
  if (value.includes('\r') || value.includes('\n')) {
    throw new TypeError(`SMTP: ${field} не должен содержать перевод строки`);
  }
}

const ADDRESS = /^[^\s<>@]+@[^\s<>@]+$/u;

function assertAddress(value: string, field: string): string {
  assertNoCrlf(value, field);
  if (!ADDRESS.test(value)) {
    throw new TypeError(`SMTP: ${field} должен быть адресом вида user@example.com`);
  }
  return value;
}

const MAX_FOLDED_VALUE_BYTES = 68; // 78 минус "Subject: "
const MAX_ENCODED_WORD_BYTES = 39; // base64(39) + "=?UTF-8?B?" + "?=" = 64

function foldAsciiHeader(value: string): string {
  const words = value.split(' ');
  const lines: string[] = [];
  let line = '';

  for (const word of words) {
    if (line === '') {
      line = word;
      continue;
    }

    if (
      Buffer.byteLength(line, 'utf8') + 1 + Buffer.byteLength(word, 'utf8') <=
      MAX_FOLDED_VALUE_BYTES
    ) {
      line += ` ${word}`;
      continue;
    }

    lines.push(line);
    line = ` ${word}`;
  }

  lines.push(line);
  return lines.join('\r\n');
}

function encodeSubject(value: string): string {
  assertNoCrlf(value, 'subject');

  if (/^[\x20-\x7e]*$/u.test(value)) return foldAsciiHeader(value);

  // RFC 2047: не-ASCII — encoded-words, каждый ≤75 байт; режем по code point,
  // чтобы не разорвать UTF-8 sequence. Соседние слова складываем через CRLF.
  const chunks: string[] = [];
  let chunk = '';
  let bytes = 0;

  for (const character of value) {
    const size = Buffer.byteLength(character, 'utf8');

    if (bytes + size > MAX_ENCODED_WORD_BYTES && chunk !== '') {
      chunks.push(chunk);
      chunk = '';
      bytes = 0;
    }

    chunk += character;
    bytes += size;
  }

  if (chunk !== '') chunks.push(chunk);

  return chunks
    .map((part) => `=?UTF-8?B?${Buffer.from(part, 'utf8').toString('base64')}?=`)
    .join('\r\n ');
}

function normalizeBody(value: string): string {
  return value.replace(/\r\n/gu, '\n').replace(/\r/gu, '\n').replace(/\n/gu, '\r\n');
}

function base64Body(value: string): string {
  const encoded = Buffer.from(value, 'utf8').toString('base64');
  return (encoded.match(/.{1,76}/gu) ?? []).join('\r\n');
}

function domainOf(address: string): string {
  const at = address.lastIndexOf('@');
  const domain = at === -1 ? '' : address.slice(at + 1);
  return domain === '' ? 'localhost' : domain;
}

function buildPart(contentType: string, content: string, eightBit: boolean): string {
  const cte = eightBit ? '8bit' : 'base64';
  const body = eightBit ? normalizeBody(content) : base64Body(content);

  return (
    `Content-Type: ${contentType}; charset=utf-8\r\n` +
    `Content-Transfer-Encoding: ${cte}\r\n\r\n` +
    body
  );
}

interface BuiltMessage {
  payload: string;
  eightBit: boolean;
}

function buildMessage(message: MailMessage, from: string, capabilities: Set<string>): BuiltMessage {
  assertAddress(from, 'from');

  const recipients = typeof message.to === 'string' ? [message.to] : [...message.to];

  if (recipients.length === 0) {
    throw new TypeError('SMTP: to не может быть пустым');
  }

  for (const recipient of recipients) assertAddress(recipient, 'to');

  const eightBit = capabilities.has('8BITMIME');
  const headers = [
    `From: ${from}`,
    `To: ${recipients.join(', ')}`,
    ...(message.replyTo === undefined
      ? []
      : [`Reply-To: ${assertAddress(message.replyTo, 'replyTo')}`]),
    `Subject: ${encodeSubject(message.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${randomUUID()}@${domainOf(from)}>`,
    'MIME-Version: 1.0',
  ];

  let body: string;

  if (message.html !== undefined) {
    const boundary = `angarika-${randomUUID()}`;
    headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
    body =
      `--${boundary}\r\n${buildPart('text/plain', message.text, eightBit)}\r\n` +
      `--${boundary}\r\n${buildPart('text/html', message.html, eightBit)}\r\n` +
      `--${boundary}--`;
  } else {
    headers.push('Content-Type: text/plain; charset=utf-8');
    headers.push(`Content-Transfer-Encoding: ${eightBit ? '8bit' : 'base64'}`);
    body = eightBit ? normalizeBody(message.text) : base64Body(message.text);
  }

  const raw = `${headers.join('\r\n')}\r\n\r\n${body}`;

  for (const line of raw.split(/\r?\n/u)) {
    if (Buffer.byteLength(line, 'utf8') > 998) {
      throw new TypeError('SMTP: строка сообщения длиннее 998 байт');
    }
  }

  // DOT-stuffing: строка, начинающаяся с точки, удваивается — иначе SMTP
  // примет её за конец DATA и обрежет письмо.
  const stuffed = raw
    .replace(/\r\n/gu, '\n')
    .replace(/\r/gu, '\n')
    .split('\n')
    .map((line) => (line.startsWith('.') ? `.${line}` : line))
    .join('\r\n');

  return { payload: `${stuffed}\r\n.\r\n`, eightBit };
}

export class SmtpMail implements MailPort {
  readonly #options: SmtpMailOptions;

  constructor(options: SmtpMailOptions) {
    if (options.host === '') throw new TypeError('SMTP: host обязателен');
    this.#options = options;
  }

  async send(message: MailMessage): Promise<void> {
    const recipients = typeof message.to === 'string' ? [message.to] : [...message.to];
    const session = await openSession(this.#options);

    try {
      if (
        this.#options.user !== undefined &&
        this.#options.secure !== true &&
        this.#options.requireTls === false
      ) {
        const warning = 'SMTP: requireTls: false и AUTH включён — AUTH PLAIN уйдёт в открытом виде';
        if (this.#options.onWarning !== undefined) this.#options.onWarning(warning);
        else process.emitWarning(warning, { code: 'ANGARIKA_SMTP_INSECURE_AUTH' });
      }

      if (this.#options.user !== undefined) {
        await authenticate(session, this.#options.user, this.#options.pass ?? '');
      }

      const built = buildMessage(message, this.#options.from, session.capabilities);

      if (
        session.sizeLimit !== undefined &&
        Buffer.byteLength(built.payload, 'utf8') > session.sizeLimit
      ) {
        throw new SmtpError(
          `SMTP: сообщение ${String(Buffer.byteLength(built.payload, 'utf8'))} байт ` +
            `больше лимита сервера ${String(session.sizeLimit)} байт`,
          null,
          false,
        );
      }

      const mailFrom = `MAIL FROM:<${this.#options.from}>${built.eightBit ? ' BODY=8BITMIME' : ''}`;

      expectCode(await command(session.socket, session.reader, mailFrom), 250, 'MAIL FROM');

      for (const recipient of recipients) {
        expectCode(
          await command(session.socket, session.reader, `RCPT TO:<${recipient}>`),
          250,
          'RCPT TO',
        );
      }

      expectCode(await command(session.socket, session.reader, 'DATA'), 354, 'DATA');
      session.socket.write(built.payload);
      expectCode(await readReply(session.reader), 250, 'DATA (тело)');

      // Письмо уже принято; ошибка QUIT не отменяет доставку.
      try {
        await command(session.socket, session.reader, 'QUIT');
      } catch {
        // соединение закрыли раньше 221 — не ошибка отправки
      }

      session.socket.end();
    } catch (error) {
      session.socket.destroy();
      throw error;
    } finally {
      session.reader.close();
    }
  }
}

/** Каноничная фабрика SMTP-релея: то же, что `new SmtpMail(options)`. */
export function createSmtpMail(options: SmtpMailOptions): SmtpMail {
  return new SmtpMail(options);
}

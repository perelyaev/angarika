import { connect, type Socket } from 'node:net';

/**
 * Сырой TCP-клиент для транспортных тестов.
 *
 * Нужен там, где `fetch` бессилен: полузакрытие сокета, «послал и не читаю»
 * (медленный клиент), «послал и жду» (in-flight), keep-alive без переиспользования,
 * chunked-ответы, которые не должны дочитываться.
 *
 * Один общий хелпер на все транспортные и shutdown-тесты: иначе через месяц
 * получится три несовместимых клиента для одних и тех же задач.
 */
export interface RawResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

const HEADER_END = '\r\n\r\n';

export class RawClient {
  readonly #socket: Socket;
  #buffer = Buffer.alloc(0);
  #closed = false;
  #waiters: (() => void)[] = [];

  private constructor(socket: Socket) {
    this.#socket = socket;

    socket.on('data', (chunk: Buffer) => {
      this.#buffer = Buffer.concat([this.#buffer, chunk]);
      this.#wake();
    });

    socket.on('close', () => {
      this.#closed = true;
      this.#wake();
    });

    socket.on('error', () => {
      this.#closed = true;
      this.#wake();
    });
  }

  static connect(port: number, host = '127.0.0.1'): Promise<RawClient> {
    return new Promise((resolve, reject) => {
      const socket = connect({ port, host });
      const client = new RawClient(socket);

      socket.once('connect', () => {
        resolve(client);
      });
      socket.once('error', reject);
    });
  }

  get closed(): boolean {
    return this.#closed;
  }

  /** Отправляет запрос, но не читает ответ — как медленный клиент. */
  request(
    method: string,
    path: string,
    options: { headers?: Record<string, string>; body?: string; keepAlive?: boolean } = {},
  ): void {
    const headers: Record<string, string> = {
      host: '127.0.0.1',
      ...(options.keepAlive === false ? { connection: 'close' } : { connection: 'keep-alive' }),
      ...options.headers,
    };

    if (options.body !== undefined)
      headers['content-length'] = String(Buffer.byteLength(options.body));

    let head = `${method} ${path} HTTP/1.1\r\n`;
    for (const [key, value] of Object.entries(headers)) head += `${key}: ${value}\r\n`;
    head += '\r\n';

    this.#socket.write(head + (options.body ?? ''));
  }

  /** Пишет в сокет произвольные байты: битые запросы, CL больше тела и т.п. */
  write(raw: string): void {
    this.#socket.write(raw);
  }

  /** Полуразрыв: отправляем FIN, но соединение ещё может принимать данные. */
  halfClose(): void {
    this.#socket.end();
  }

  destroy(): void {
    this.#socket.destroy();
  }

  async readResponse(): Promise<RawResponse> {
    await this.#waitFor(() => this.#buffer.includes(HEADER_END), 'заголовки ответа');

    const headerEnd = this.#buffer.indexOf(HEADER_END);
    const head = this.#buffer.subarray(0, headerEnd).toString('latin1');
    const [statusLine = '', ...lines] = head.split('\r\n');
    const status = Number(statusLine.split(' ')[1] ?? 0);

    const headers: Record<string, string> = {};
    for (const line of lines) {
      const separator = line.indexOf(':');
      if (separator === -1) continue;
      headers[line.slice(0, separator).trim().toLowerCase()] = line.slice(separator + 1).trim();
    }

    const bodyStart = headerEnd + HEADER_END.length;
    let body: Buffer;

    if (headers['transfer-encoding']?.toLowerCase().includes('chunked') === true) {
      body = await this.#readChunked(bodyStart);
    } else if (headers['content-length'] !== undefined) {
      const length = Number(headers['content-length']);
      await this.#waitFor(
        () => this.#buffer.length >= bodyStart + length,
        `тело длиной ${String(length)}`,
      );
      body = this.#buffer.subarray(bodyStart, bodyStart + length);
      this.#buffer = this.#buffer.subarray(bodyStart + length);
    } else {
      // Ответ до закрытия соединения (Connection: close, без длины).
      await this.#waitFor(() => this.#closed, 'закрытие соединения');
      body = this.#buffer.subarray(bodyStart);
      this.#buffer = Buffer.alloc(0);
    }

    return { status, headers, body: body.toString('utf8') };
  }

  async #readChunked(start: number): Promise<Buffer> {
    const parts: Buffer[] = [];
    let position = start;

    for (;;) {
      await this.#waitFor(() => this.#buffer.includes('\r\n', position), 'размер чанка');

      const lineEnd = this.#buffer.indexOf('\r\n', position);
      const size = Number.parseInt(this.#buffer.subarray(position, lineEnd).toString('latin1'), 16);

      if (size === 0) {
        this.#buffer = this.#buffer.subarray(lineEnd + 2 + 2);
        break;
      }

      await this.#waitFor(() => this.#buffer.length >= lineEnd + 2 + size + 2, 'тело чанка');

      parts.push(this.#buffer.subarray(lineEnd + 2, lineEnd + 2 + size));
      position = lineEnd + 2 + size + 2;
    }

    return Buffer.concat(parts);
  }

  async waitClosed(timeoutMs = 3000): Promise<void> {
    if (this.#closed) return;

    await Promise.race([
      this.#waitFor(() => this.#closed, 'закрытие'),
      new Promise<void>((_resolve, reject) => {
        setTimeout(() => {
          reject(new Error('соединение не закрылось за отведённое время'));
        }, timeoutMs);
      }),
    ]);
  }

  #wake(): void {
    const waiters = this.#waiters;
    this.#waiters = [];
    for (const wake of waiters) wake();
  }

  async #waitFor(check: () => boolean, what: string): Promise<void> {
    while (!check()) {
      if (this.#closed) {
        throw new Error(`соединение закрылось, не дождавшись: ${what}`);
      }
      await new Promise<void>((resolve) => {
        this.#waiters.push(resolve);
      });
    }
  }
}

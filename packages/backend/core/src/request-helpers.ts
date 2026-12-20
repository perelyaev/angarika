import { Context } from './context.js';
import { HttpError, toHttpError, expectedHttpError } from './errors.js';
import type { RawBody, RawResponse, RequestLike } from './http.js';
import type { Messages } from './messages.js';
import type { ValidatorPort } from './ports.js';
import { LiteResponse } from './response.js';
import type { RouteSchemas } from './router.js';
import type { StandardSchemaV1 } from './schema.js';
import type { WebSocketMessageSchemas } from './ws.js';

/**
 * Маркер «хендлер не выполнялся»: middleware мог не вызвать next().
 * Символ, а не undefined, чтобы не путать с явным `return undefined` из хендлера.
 */
export const NOT_HANDLED: unique symbol = Symbol('not-handled');

/**
 * Готовый Set для query-ключей-массивов роута: строится при регистрации,
 * а не на каждом запросе (две аллокации Set в горячем пути).
 */
const queryArraySets = new WeakMap<object, ReadonlySet<string>>();

/** Готовит Set query-массивов при регистрации роута. */
export function setQueryArrays(schemas: RouteSchemas, arrays: readonly string[]): void {
  queryArraySets.set(schemas, new Set(arrays));
}

/**
 * Результат хендлера -> «сырой» ответ.
 *
 * Для лёгких Response от ctx.json/ctx.text тело берём без всякой сборки —
 * в нём уже лежит строка. Настоящий Response с телом отдаём потоком: читать
 * его в память целиком нельзя — хендлер мог вернуть прокси или файл.
 */
export function mergeResponseHeaders(
  response: RawResponse,
  headers: Readonly<Record<string, string>>,
): RawResponse {
  const entries = Object.entries(headers);
  if (entries.length === 0) return response;

  const existing = new Set(response.headers.map(([name]) => name.toLowerCase()));
  return {
    ...response,
    headers: [
      ...response.headers,
      ...entries.filter(([name]) => !existing.has(name.toLowerCase())),
    ],
  };
}

export function toRawResponse(result: unknown, requestId: string): RawResponse {
  if (result instanceof LiteResponse) {
    const raw = result.toRaw();

    if (raw !== null) {
      // В заголовках лёгкого ответа requestId уже есть — копировать не нужно.
      return raw;
    }
  }

  if (result instanceof Response) {
    const headers: [string, string][] = [];

    for (const [key, value] of result.headers) {
      headers.push([key, value]);
    }

    const outHeaders = withRequestId(headers, requestId);

    if (result.body === null) {
      return { status: result.status, headers: outHeaders, body: null };
    }

    return { status: result.status, headers: outHeaders, body: readStream(result.body) };
  }

  return {
    status: 200,
    headers: [
      ['content-type', 'application/json; charset=utf-8'],
      ['x-request-id', requestId],
    ],
    body: JSON.stringify(result ?? null),
  };
}

/**
 * ReadableStream -> AsyncIterable без буферизации.
 *
 * Symbol.asyncIterator у ReadableStream есть не во всех средах, поэтому
 * используем reader напрямую — это работает везде, где есть Web Streams.
 */
async function* readStream(stream: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const reader = stream.getReader();

  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return;
      yield chunk.value;
    }
  } finally {
    // Отмена нужна и при нормальном EOF: она освобождает Web Stream,
    // а через Readable.toWeb — file descriptor статики. Без неё обрыв
    // клиента оставлял бы открытые файлы.
    try {
      await reader.cancel();
    } catch {
      // Поток уже закрыт/отменён — освобождать нечего.
    }
    reader.releaseLock();
  }
}

/**
 * requestId из счётчика, а не randomUUID на каждый запрос.
 *
 * crypto.randomUUID — это генерация 128 случайных бит и строка с дефисами,
 * заметная цена на горячем пути. Уникальности в пределах процесса хватает:
 * префикс случайный (не пересечётся между рестартами), счётчик монотонный.
 * Если понадобится криптостойкость (например, в токенах) — это другой API.
 */
const REQUEST_PREFIX = crypto.randomUUID().slice(0, 8);
let requestCounter = 0;

export function nextRequestId(): string {
  requestCounter += 1;
  return `${REQUEST_PREFIX}-${String(requestCounter)}`;
}

/** Маска входящего x-request-id; общая с клиентскими генераторами. */
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,128}$/u;

/**
 * Входящий x-request-id принимаем только в безопасном ASCII-диапазоне.
 * Пробелы, переводы строк и не-ASCII не отклоняют запрос — просто
 * заменяются сгенерированным id.
 */
export function inboundRequestId(request: RequestLike): string | undefined {
  const value = request.headers.get('x-request-id');
  return value !== null && REQUEST_ID_PATTERN.test(value) ? value : undefined;
}

/**
 * Транспорт может сгенерировать requestId для ответа, который не проходит
 * через app.handle (например, 413 на уровне чтения тела).
 */
export function createRequestId(): string {
  return nextRequestId();
}

function withRequestId(
  headers: readonly (readonly [string, string])[],
  requestId: string,
): [string, string][] {
  // Один проход и одна аллокация: раньше массив копировался дважды.
  const out: [string, string][] = [];
  let has = false;

  for (const [key, value] of headers) {
    if (key.toLowerCase() === 'x-request-id') has = true;
    out.push([key, value]);
  }

  if (!has) out.push(['x-request-id', requestId]);
  return out;
}

export function toResponse(raw: RawResponse): Response {
  const headers = new Headers();

  for (const [key, value] of raw.headers) {
    headers.set(key, value);
  }

  const init: ResponseInit = {
    status: raw.status,
    ...(raw.statusText === undefined ? {} : { statusText: raw.statusText }),
    headers,
  };

  const body = raw.body;

  if (isByteBody(body)) {
    // Размер известен — Content-Length экономит chunked.
    if (!headers.has('content-length')) {
      headers.set(
        'content-length',
        String(typeof body === 'string' ? byteLength(body) : body.byteLength),
      );
    }
    return new Response(body, init);
  }

  if (body === null) {
    return new Response(null, init);
  }

  return new Response(iterableToStream(body), init);
}

function isByteBody(body: RawBody): body is string | Uint8Array<ArrayBuffer> {
  return typeof body === 'string' || body instanceof Uint8Array;
}

// Один энкодер на модуль: TextEncoder — Web-стандарт, node:* в ядре нет.
const textEncoder = new TextEncoder();

function byteLength(value: string): number {
  return textEncoder.encode(value).byteLength;
}

/**
 * Прогоняет схемы роута. Sync-only: спецификация Standard Schema допускает
 * промис, но в декларативном режиме async-схемы дают ветвление в горячем пути.
 * Для них есть контекстный `ctx.validate()` — он тоже sync, но позиция явная.
 */
export function validateSchemas(
  ctx: Context,
  schemas: RouteSchemas,
  validator: ValidatorPort,
  messages: Messages,
): void {
  if (schemas.body !== undefined) {
    ctx.body = runSchema(validator, schemas.body, ctx.body, messages);
  }

  if (schemas.query !== undefined) {
    // Один проход по параметрам: array-ключи получают все значения, скаляры —
    // последнее вхождение (как Object.fromEntries раньше). getAll() и второй
    // Set больше не нужны: их стоимость была на каждом запросе.
    ctx.input.query = runSchema(
      validator,
      schemas.query,
      queryObject(ctx.query, queryArraySets.get(schemas)),
      messages,
    );
  }

  if (schemas.headers !== undefined) {
    ctx.input.headers = runSchema(validator, schemas.headers, headerObject(ctx.request), messages);
  }
}

/**
 * Query -> объект для схемы. Один проход, без промежуточных массивов.
 *
 * `__proto__` из строки запроса не должен менять прототип объекта: раньше
 * Object.fromEntries создавал own-свойство, теперь это делает defineProperty.
 */
function queryObject(
  query: URLSearchParams,
  arrays: ReadonlySet<string> | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};

  if (arrays === undefined || arrays.size === 0) {
    for (const [key, value] of query) defineQueryValue(out, key, value);
    return out;
  }

  for (const [key, value] of query) {
    if (!arrays.has(key)) {
      defineQueryValue(out, key, value);
      continue;
    }

    const existing = out[key];

    if (Array.isArray(existing)) existing.push(value);
    else defineQueryValue(out, key, [value]);
  }

  return out;
}

function defineQueryValue(target: Record<string, unknown>, key: string, value: unknown): void {
  if (key === '__proto__') {
    Object.defineProperty(target, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
    return;
  }

  target[key] = value;
}

function runSchema(
  validator: ValidatorPort,
  schema: StandardSchemaV1,
  value: unknown,
  messages: Messages,
): unknown {
  let result: ReturnType<ValidatorPort['validate']>;

  try {
    result = validator.validate(schema, value);
  } catch (error) {
    const httpError = toHttpError(error, messages);
    if (httpError !== null) throw httpError;
    throw error;
  }

  if (!result.ok) {
    // Один throw без стека: ожидаемый 400 — нормальный исход.
    throw expectedHttpError(400, messages.validation_error, {
      code: 'validation_error',
      issues: result.issues,
    });
  }

  return result.value;
}

/** Заголовки как объект для схемы: нужен перебор, а HeadersLike его не обещает. */
function headerObject(request: RequestLike): Record<string, string> {
  if (request.headersEntries !== undefined) {
    return Object.fromEntries(request.headersEntries());
  }

  const headers = request.headers as unknown as Headers;
  if (typeof headers.entries === 'function') {
    return Object.fromEntries(headers.entries());
  }

  throw new HttpError(500, 'Схема headers требует перечислимых заголовков', {
    code: 'headers_not_enumerable',
  });
}

/** Регистрация схемы: не-схема должна падать здесь, а не на первом запросе. */
export function assertSchemas(path: string, schemas: RouteSchemas): void {
  for (const field of ['body', 'query', 'headers', 'response'] as const) {
    const schema = schemas[field];
    if (schema === undefined) continue;

    if (!isStandardSchema(schema)) {
      throw new TypeError(
        `Роут ${path}: поле ${field} должно быть Standard Schema (объект с ~standard.validate)`,
      );
    }
  }
}

/**
 * Контракт WS-сообщений проверяется при регистрации, но не на каждом кадре:
 * runtime-вход в ws-хендлер остаётся сырым (парсинг — ответственность хендлера).
 * Иначе не-схема просто не попадёт в IR и упадёт позже в генераторе клиента.
 */
export function assertWebSocketMessages(
  path: string,
  messages: WebSocketMessageSchemas | undefined,
): void {
  if (messages === undefined) return;

  for (const field of ['inbound', 'outbound'] as const) {
    const schema = messages[field];
    if (schema === undefined) continue;

    if (!isStandardSchema(schema)) {
      throw new TypeError(
        `Роут WS ${path}: messages.${field} должно быть Standard Schema (объект с ~standard.validate)`,
      );
    }
  }
}

function isStandardSchema(schema: unknown): schema is StandardSchemaV1 {
  const props = (schema as { '~standard'?: { validate?: unknown } })['~standard'];
  return typeof props?.validate === 'function';
}

/** Из запроса: какие subprotocol'ы клиент предложил в Sec-WebSocket-Protocol. */
export function offeredSubprotocols(request: RequestLike): string[] {
  const header = request.headers.get('sec-websocket-protocol');
  if (header === null) return [];

  return header
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

/**
 * Whitelist заголовков handshake-ответа. Сейчас разрешён только subprotocol:
 * расширения (permessage-deflate) — позже, отдельным решением.
 */
const HANDSHAKE_HEADER_WHITELIST = new Set(['sec-websocket-protocol']);

export function filterHandshakeHeaders(
  headers: readonly (readonly [string, string])[] | undefined,
): (readonly [string, string])[] {
  if (headers === undefined) return [];

  return headers.filter(([key]) => HANDSHAKE_HEADER_WHITELIST.has(key.toLowerCase()));
}

/** AsyncIterable -> ReadableStream: тело уходит клиенту по мере готовности. */
function iterableToStream(body: AsyncIterable<Uint8Array>): ReadableStream<Uint8Array> {
  const iterator = body[Symbol.asyncIterator]();

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const chunk = await iterator.next();
      if (chunk.done === true) {
        controller.close();
        return;
      }
      controller.enqueue(chunk.value);
    },
    async cancel() {
      await iterator.return?.();
    },
  });
}

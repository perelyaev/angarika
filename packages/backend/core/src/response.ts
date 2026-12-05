import type { RawResponse } from './http.js';

type LiteBody = string | Uint8Array<ArrayBuffer> | null;

/**
 * Локальный синоним HeadersInit: ядро собирается с DOM-типами, а Node-пакет
 * проверяет исходники ядра без lib.dom (у него RequestInit из @types/node).
 */
type HeadersInitLike =
  Headers | readonly (readonly [string, string])[] | Record<string, string | undefined>;

/**
 * Лёгкий Response для ctx.json/ctx.text.
 *
 * Настоящий Response здесь не нужен: он стоит ~6 мкс и тянет Headers, а тело
 * у нас уже есть строкой. Но пользователь вправе ждать Response — поэтому
 * прототип подменяется на Response.prototype, `instanceof Response` работает,
 * а настоящий объект создаётся лениво, только если к нему реально обратятся.
 *
 * Тот же приём использует @hono/node-server — без него ctx.text() вдвое
 * медленнее, чем возврат объекта.
 */
export class LiteResponse {
  readonly #body: LiteBody;
  readonly #init: ResponseInit;
  readonly #status: number;
  readonly #headers: readonly (readonly [string, string])[];

  constructor(body: LiteBody, init: ResponseInit, headers: readonly (readonly [string, string])[]) {
    this.#body = body;
    this.#init = init;
    this.#status = init.status ?? 200;
    this.#headers = headers;
  }

  #real(): Response {
    let real = materialized.get(this);
    if (real === undefined) {
      // Собираем Headers через append: так несколько Set-Cookie не склеиваются
      // в один заголовок, а сам вызов не требует DOM-типа HeadersInit.
      const headers = new Headers();
      for (const [key, value] of this.#headers) headers.append(key, value);

      real = new Response(this.#body, { ...this.#init, headers });
      materialized.set(this, real);
    }
    return real;
  }

  /** Уже превращался в настоящий (например, middleware потрогал headers). */
  isMaterialized(): boolean {
    return materialized.has(this);
  }

  /**
   * Быстрый ответ без Response. Возвращает null, если тело не строка/байты —
   * тогда вызывающий идёт обычным путём через arrayBuffer.
   */
  toRaw(): RawResponse | null {
    if (this.isMaterialized()) return null;

    const body = this.#body;
    if (body !== null && typeof body !== 'string' && !(body instanceof Uint8Array)) return null;

    return {
      status: this.#status,
      headers: this.#headers,
      ...(this.#init.statusText === undefined ? {} : { statusText: this.#init.statusText }),
      body,
    };
  }

  get status(): number {
    return this.#status;
  }

  get statusText(): string {
    return this.#init.statusText ?? '';
  }

  get ok(): boolean {
    return this.#status >= 200 && this.#status < 300;
  }

  get headers(): Headers {
    return this.#real().headers;
  }

  get body(): ReadableStream<Uint8Array> | null {
    return this.#real().body;
  }

  get bodyUsed(): boolean {
    return this.#real().bodyUsed;
  }

  get redirected(): boolean {
    return this.#real().redirected;
  }

  get type(): string {
    return this.#real().type;
  }

  get url(): string {
    return this.#real().url;
  }

  arrayBuffer(): Promise<ArrayBuffer> {
    return this.#real().arrayBuffer();
  }

  blob(): Promise<Blob> {
    return this.#real().blob();
  }

  bytes(): Promise<Uint8Array> {
    return this.#real().bytes();
  }

  formData(): Promise<FormData> {
    return this.#real().formData();
  }

  json(): Promise<unknown> {
    return this.#real().json();
  }

  text(): Promise<string> {
    return this.#real().text();
  }

  clone(): Response {
    return this.#real().clone();
  }
}

// Чтобы `liteResponse instanceof Response` был true — этого ждут и ядро, и хендлеры.
Object.setPrototypeOf(LiteResponse.prototype, Response.prototype);
Object.setPrototypeOf(LiteResponse, Response);

const materialized = new WeakMap<LiteResponse, Response>();

/**
 * Заголовки для лёгкого ответа. В горячем пути init.headers не передан,
 * поэтому получаем готовый массив — без создания Headers. requestId кладём
 * сюда же, чтобы на выходе не копировать массив ещё раз.
 */
export function liteHeaders(
  init: HeadersInitLike | undefined,
  contentType: string,
  requestId: string,
): readonly (readonly [string, string])[] {
  if (init === undefined) {
    return [
      ['content-type', contentType],
      ['x-request-id', requestId],
    ];
  }

  if (init instanceof Headers) {
    const pairs: [string, string][] = [];
    init.forEach((value, key) => {
      pairs.push([key, value]);
    });
    return finishHeaders(pairs, contentType, requestId);
  }

  if (Array.isArray(init)) {
    // Array.isArray сужает union до any[]; возвращаем форму пар явно.
    const pairs = (init as readonly (readonly [string, string])[]).map(
      ([key, value]) => [key.toLowerCase(), value] as const,
    );
    return finishHeaders(pairs, contentType, requestId);
  }

  return finishHeaders(
    Object.entries(init).flatMap(([key, value]) =>
      value === undefined ? [] : [[key.toLowerCase(), value] as const],
    ),
    contentType,
    requestId,
  );
}

function finishHeaders(
  pairs: readonly (readonly [string, string])[],
  contentType: string,
  requestId: string,
): readonly (readonly [string, string])[] {
  const out: (readonly [string, string])[] = [...pairs];
  let hasContentType = false;
  let hasRequestId = false;

  for (const [key] of pairs) {
    const lower = key.toLowerCase();
    if (lower === 'content-type') hasContentType = true;
    if (lower === 'x-request-id') hasRequestId = true;
  }

  if (!hasContentType) out.push(['content-type', contentType]);
  if (!hasRequestId) out.push(['x-request-id', requestId]);
  return out;
}

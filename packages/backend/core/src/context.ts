import type { RequestLike } from './http.js';
import { rememberBody } from './raw-body.js';

/** Контекст запроса: то, что видят handler и middleware. */
export type Params = Record<string, string>;

/**
 * Коды, которые реально поддерживает Response.redirect.
 * DOM-типы разрешают любой number, а undici (node) — только эти пять,
 * поэтому сужаем здесь, чтобы не ловить расхождение на границе.
 */
export type RedirectStatus = 301 | 302 | 303 | 307 | 308;

export class Context {
  /**
   * Обычно это настоящий Request. В быстром режиме адаптер может передать
   * лёгкий объект с тем же минимумом — поэтому тип здесь RequestLike, а не Request.
   */
  readonly request: RequestLike;
  readonly params: Params;
  readonly requestId: string;
  /** Состояние запроса: сюда middleware кладут user, db, trace и т.п. */
  readonly state: Map<string, unknown> = new Map<string, unknown>();
  /** Тело запроса после parseBody (JSON, form, text или null). */
  body: unknown = null;

  constructor(request: RequestLike, params: Params, requestId: string) {
    this.request = request;
    this.params = params;
    this.requestId = requestId;
  }

  get method(): string {
    return this.request.method;
  }

  get url(): URL {
    return new URL(this.request.url);
  }

  get path(): string {
    return this.url.pathname;
  }

  get query(): URLSearchParams {
    return this.url.searchParams;
  }

  header(name: string): string | null {
    return this.request.headers.get(name);
  }

  /** Читает тело: JSON при application/json, иначе текст. */
  async parseBody(): Promise<unknown> {
    if (this.body !== null) return this.body;

    const type = this.header('content-type') ?? '';
    const method = this.method;

    if (method === 'GET' || method === 'HEAD') {
      this.body = null;
      return null;
    }

    if (type.includes('application/json')) {
      const text = await this.request.text();
      this.body = text ? JSON.parse(text) : null;
      return this.body;
    }

    if (type.includes('application/x-www-form-urlencoded')) {
      const text = await this.request.text();
      this.body = Object.fromEntries(new URLSearchParams(text));
      return this.body;
    }

    this.body = await this.request.text();
    return this.body;
  }

  json(data: unknown, init?: ResponseInit): Response {
    const headers = new Headers(init?.headers);
    // Не перетираем content-type, если хендлер задал свой (например, application/problem+json).
    if (!headers.has('content-type'))
      headers.set('content-type', 'application/json; charset=utf-8');

    const body = JSON.stringify(data);
    const response = new Response(body, { ...init, headers });
    // Ядро заберёт тело отсюда, не читая поток: см. raw-body.ts.
    rememberBody(response, body);
    return response;
  }

  text(data: string, init?: ResponseInit): Response {
    const headers = new Headers(init?.headers);
    if (!headers.has('content-type')) headers.set('content-type', 'text/plain; charset=utf-8');

    const response = new Response(data, { ...init, headers });
    rememberBody(response, data);
    return response;
  }

  redirect(url: string, status: RedirectStatus = 302): Response {
    return Response.redirect(url, status);
  }
}

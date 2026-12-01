/** Контекст запроса: то, что видят handler и middleware. */
export type Params = Record<string, string>;

export class Context {
  readonly request: Request;
  readonly params: Params;
  readonly requestId: string;
  /** Состояние запроса: сюда middleware кладут user, db, trace и т.п. */
  readonly state: Map<string, unknown> = new Map();
  /** Тело запроса после parseBody (JSON, form, text или null). */
  body: unknown = null;

  constructor(request: Request, params: Params, requestId: string) {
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
    return new Response(JSON.stringify(data), {
      ...init,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        ...(init?.headers ?? {}),
      },
    });
  }

  text(data: string, init?: ResponseInit): Response {
    return new Response(data, {
      ...init,
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        ...(init?.headers ?? {}),
      },
    });
  }

  redirect(url: string, status = 302): Response {
    return Response.redirect(url, status);
  }
}

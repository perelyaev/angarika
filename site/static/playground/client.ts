// Сгенерировано из IR Angarika. Не редактируйте вручную — регенерируйте.
import type { GetUsersQuery, GetUsersResponse, PostUsersBody, PostUsersResponse, PostContactBody, PostContactResponse } from './types.js';
import { ApiError, type ErrorResponse } from './errors.js';

export interface FetchLikeResponse {
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
}

export type FetchLike = (
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    /** Отмена запроса; совместимо с fetch(RequestInit.signal). */
    signal?: AbortSignal;
  },
) => Promise<FetchLikeResponse>;

/** Опции отдельного вызова: сигнал отмены (useQuery/useMutation передают его). */
export interface RequestOptions {
  signal?: AbortSignal;
}

export interface ClientOptions {
  /** '' — относительные URL (браузер); в Node передайте абсолютный. */
  baseUrl?: string;
  fetch?: FetchLike;
  headers?: Record<string, string>;
  /** AbortSignal по умолчанию для всех запросов клиента. */
  signal?: AbortSignal;
}

export function createClient(options: ClientOptions = {}) {
  const baseUrl = options.baseUrl ?? '';
  const fetchImpl: FetchLike =
    options.fetch ??
    ((input, init) => (globalThis as unknown as { fetch: FetchLike }).fetch(input, init));

  async function call<T>(
    method: string,
    path: string,
    callOptions: { query?: object | undefined; body?: unknown } = {},
    requestOptions: RequestOptions = {},
  ): Promise<T> {
    const search = new URLSearchParams();

    if (callOptions.query !== undefined) {
      for (const [key, value] of Object.entries(callOptions.query)) {
        if (value === undefined) continue;
        if (Array.isArray(value)) {
          for (const item of value) search.append(key, String(item));
        } else {
          search.append(key, String(value));
        }
      }
    }

    const queryString = search.toString();
    const url = `${baseUrl}${path}${queryString === '' ? '' : `?${queryString}`}`;

    const headers: Record<string, string> = { ...options.headers };
    let payload: string | undefined;

    if (callOptions.body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(callOptions.body);
    }

    // signal вызова важнее дефолтного: компонент отменяет конкретный запрос.
    const signal = requestOptions.signal ?? options.signal;
    const init: {
      method: string;
      headers: Record<string, string>;
      body?: string;
      signal?: AbortSignal;
    } = { method, headers };

    if (payload !== undefined) init.body = payload;
    if (signal !== undefined) init.signal = signal;

    const response = await fetchImpl(url, init);
    const text = await response.text();

    if (!response.ok) {
      let body: ErrorResponse | null = null;

      try {
        body = text === '' ? null : (JSON.parse(text) as ErrorResponse);
      } catch {
        body = null;
      }

      throw new ApiError(response.status, body);
    }

    return (text === '' ? undefined : JSON.parse(text)) as T;
  }

  return {
  getUsers(query?: GetUsersQuery, requestOptions?: RequestOptions): Promise<GetUsersResponse> {
    return call<GetUsersResponse>('GET', "/users", { query }, requestOptions);
  },
  postUsers(body: PostUsersBody, requestOptions?: RequestOptions): Promise<PostUsersResponse> {
    return call<PostUsersResponse>('POST', "/users", { body }, requestOptions);
  },
  getUsersId(id: string, requestOptions?: RequestOptions): Promise<PostUsersResponse> {
    return call<PostUsersResponse>('GET', "/users/" + encodeURIComponent(id), {}, requestOptions);
  },
  postContact(body: PostContactBody, requestOptions?: RequestOptions): Promise<PostContactResponse> {
    return call<PostContactResponse>('POST', "/contact", { body }, requestOptions);
  },
  getAssets(rest: string, requestOptions?: RequestOptions): Promise<unknown> {
    return call<unknown>('GET', "/assets/" + rest.split('/').map(encodeURIComponent).join('/'), {}, requestOptions);
  },
  get(rest: string, requestOptions?: RequestOptions): Promise<unknown> {
    return call<unknown>('GET', "/" + rest.split('/').map(encodeURIComponent).join('/'), {}, requestOptions);
  }
  };
}

export type ApiClient = ReturnType<typeof createClient>;

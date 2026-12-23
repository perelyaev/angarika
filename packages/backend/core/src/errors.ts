import type { RawResponse } from './http.js';
import { defaultMessages, type Messages } from './messages.js';
import { AsyncSchemaError, SchemaIssuesError, type SchemaIssues } from './schema.js';

/**
 * Единый список кодов ошибок: он же enum в OpenAPI-компоненте ошибок.
 * Тексты для клиента — отдельно, в словаре messages (9a).
 */
export const errorCodes = [
  'bad_request',
  'invalid_body',
  'payload_too_large',
  'unauthorized',
  'forbidden',
  'not_found',
  'method_not_allowed',
  'conflict',
  'validation_error',
  'too_many_requests',
  'internal_error',
  'async_schema',
  'middleware_error',
  'invalid_subprotocol',
  'headers_not_enumerable',
] as const;

export type ErrorCode = (typeof errorCodes)[number];

/** HTTP-ошибка с единым JSON-форматом ответа. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  /** Ошибки валидации: уходят в корень ответа полем issues. */
  readonly issues?: SchemaIssues;

  constructor(
    status: number,
    message: string,
    options?: { code?: string; details?: unknown; issues?: SchemaIssues },
  ) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = options?.code ?? defaultCode(status);
    if (options?.details !== undefined) this.details = options.details;
    if (options?.issues !== undefined) this.issues = options.issues;
  }
}

function defaultCode(status: number): string {
  switch (status) {
    case 400:
      return 'bad_request';
    case 401:
      return 'unauthorized';
    case 403:
      return 'forbidden';
    case 404:
      return 'not_found';
    case 409:
      return 'conflict';
    case 422:
      return 'validation_error';
    case 413:
      return 'payload_too_large';
    case 429:
      return 'too_many_requests';
    default:
      return 'internal_error';
  }
}

/**
 * Ожидаемая 4xx-ошибка без стека: создаётся через prototype, минуя
 * Error-конструктор. Стек — диагностический инструмент для неожиданных
 * ситуаций (500); нормальный исход 400 не должен платить за него.
 *
 * instanceof HttpError сохраняется, поэтому toRawErrorResponse и логирование
 * работают без изменений.
 */
export function expectedHttpError(
  status: number,
  message: string,
  options?: { code?: string; details?: unknown; issues?: SchemaIssues },
): HttpError {
  const error = Object.create(HttpError.prototype) as Record<string, unknown>;

  error.name = 'HttpError';
  error.message = message;
  error.status = status;
  error.code = options?.code ?? defaultCode(status);

  if (options?.details !== undefined) error.details = options.details;
  if (options?.issues !== undefined) error.issues = options.issues;

  return error as unknown as HttpError;
}

/**
 * Единая классификация ошибок валидации.
 *
 * AsyncSchemaError — ошибка конфигурации роута (500), SchemaIssuesError —
 * невалидный вход (400). Различение по типу, а не по подстроке, как требует api.md.
 * Тексты берутся из словаря сообщений приложения.
 */
export function toHttpError(
  error: unknown,
  messages: Messages = defaultMessages,
): HttpError | null {
  if (error instanceof AsyncSchemaError) {
    return new HttpError(500, messages.async_schema, { code: 'async_schema' });
  }

  if (error instanceof SchemaIssuesError) {
    return expectedHttpError(400, messages.validation_error, {
      code: 'validation_error',
      issues: error.issues,
    });
  }

  return null;
}

/**
 * Ошибка -> «сырой» ответ. Транспорт сам решит, как его записать:
 * Fetch-путь обернёт в Response, Node-адаптер отправит в сокет напрямую.
 */
export function toRawErrorResponse(
  error: unknown,
  requestId: string,
  messages: Messages = defaultMessages,
): RawResponse {
  const httpError = error instanceof HttpError ? error : null;

  if (httpError === null) {
    // Не-Error и Error без статуса наружу отдаём одинаково: детали падения
    // не должны утекать клиенту, они уходят в лог транспорта.
    return rawError(500, 'internal_error', messages.internal_error, requestId);
  }

  return rawError(
    httpError.status,
    httpError.code,
    httpError.message,
    requestId,
    httpError.details,
    httpError.issues,
  );
}

/** Удобная обёртка для тех, кто работает только с Fetch API. */
export function toErrorResponse(
  error: unknown,
  requestId: string,
  messages: Messages = defaultMessages,
): Response {
  const raw = toRawErrorResponse(error, requestId, messages);
  const headers = new Headers();

  for (const [key, value] of raw.headers) {
    headers.set(key, value);
  }

  // Ошибки всегда отдаются JSON-строкой (см. rawError), потоков здесь не бывает.
  return new Response(typeof raw.body === 'string' ? raw.body : null, {
    status: raw.status,
    headers,
  });
}

function rawError(
  status: number,
  code: string,
  message: string,
  requestId: string,
  details?: unknown,
  issues?: SchemaIssues,
): RawResponse {
  const body: Record<string, unknown> = { ok: false, error: message, code, requestId };
  if (details !== undefined) body.details = details;
  if (issues !== undefined) body.issues = issues;

  return {
    status,
    headers: [
      ['content-type', 'application/json; charset=utf-8'],
      ['x-request-id', requestId],
    ],
    body: JSON.stringify(body),
  };
}

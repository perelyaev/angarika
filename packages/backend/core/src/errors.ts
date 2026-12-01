/** HTTP-ошибка с единым JSON-форматом ответа. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, message: string, options?: { code?: string; details?: unknown }) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = options?.code ?? defaultCode(status);
    if (options?.details !== undefined) this.details = options.details;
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
    case 429:
      return 'too_many_requests';
    default:
      return 'internal_error';
  }
}

export function toErrorResponse(error: unknown, requestId: string): Response {
  const httpError = error instanceof HttpError ? error : null;

  if (!httpError && !(error instanceof Error)) {
    return errorResponse(500, 'internal_error', 'Внутренняя ошибка', requestId);
  }

  if (!httpError) {
    return errorResponse(500, 'internal_error', 'Внутренняя ошибка', requestId);
  }

  return errorResponse(
    httpError.status,
    httpError.code,
    httpError.message,
    requestId,
    httpError.details,
  );
}

function errorResponse(
  status: number,
  code: string,
  message: string,
  requestId: string,
  details?: unknown,
): Response {
  const body: Record<string, unknown> = { ok: false, error: message, code, requestId };
  if (details !== undefined) body.details = details;

  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

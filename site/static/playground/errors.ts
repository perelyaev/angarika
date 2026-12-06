// Сгенерировано из IR Angarika. Не редактируйте вручную — регенерируйте.
export interface ErrorResponse {
  readonly ok: false;
  readonly error: string;
  readonly code: string;
  readonly requestId: string;
  readonly issues?: unknown[];
}

export type ApiErrorCode =
  | "validation_error"
  | "invalid_body"
  | "payload_too_large"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "internal_error"
  | "too_many_requests"
  | "conflict";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string;
  readonly issues?: unknown[];

  constructor(status: number, body: ErrorResponse | null) {
    super(body === null ? `HTTP ${String(status)}` : body.error);
    this.name = 'ApiError';
    this.status = status;
    this.code = body === null ? 'internal_error' : body.code;
    this.requestId = body === null ? '' : body.requestId;
    if (body?.issues !== undefined) this.issues = body.issues;
  }
}

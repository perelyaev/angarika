import type { AdminCommandErrorCode, AdminErrorCode, AdminIssue } from './types.js';

/** Известная доменному коду ошибка команды: превращается в штатный error-envelope. */
export class AdminCommandError extends Error {
  readonly code: AdminCommandErrorCode;
  readonly issues?: readonly AdminIssue[];

  constructor(
    code: AdminCommandErrorCode,
    message: string,
    options: { readonly issues?: readonly AdminIssue[] } = {},
  ) {
    super(message);
    this.name = 'AdminCommandError';
    this.code = code;
    if (options.issues !== undefined) this.issues = options.issues;
  }
}

export function isAdminErrorCode(value: string): value is AdminErrorCode {
  switch (value) {
    case 'invalid_credentials':
    case 'unauthenticated':
    case 'session_expired':
    case 'forbidden':
    case 'csrf_failed':
    case 'origin_failed':
    case 'validation_error':
    case 'invalid_input':
    case 'conflict':
    case 'command_failed':
    case 'not_found':
    case 'method_not_allowed':
    case 'rate_limited':
    case 'internal_error':
      return true;
    default:
      return false;
  }
}

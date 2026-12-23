import { HttpError } from './errors.js';

/**
 * 405: путь существует, но метода для него нет.
 *
 * `Allow` добавляет пайплайн: он же решает, что guards на 405 не выполняются.
 * Класс не экспортируется из корня: снаружи контракт — `code` в теле ответа и
 * заголовок `Allow`, а не `instanceof`.
 */
export class MethodNotAllowedError extends HttpError {
  readonly allowed: readonly string[];

  constructor(message: string, allowed: readonly string[]) {
    super(405, message, { code: 'method_not_allowed' });
    this.name = 'MethodNotAllowedError';
    this.allowed = allowed;
  }
}

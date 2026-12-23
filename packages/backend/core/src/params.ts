import { HttpError } from './errors.js';
import type { Messages } from './messages.js';

/**
 * Декодирует именованные параметры пути один раз, на входе в приложение.
 *
 * Wildcard `*` остаётся сырым: он содержит слэши, и декодирование `%2F`
 * смешало бы сегменты — для файловых хендлеров это прямой path traversal.
 * Битое процентное кодирование — 400, а не 500 из decodeURIComponent
 * в пользовательском коде.
 */
export function decodeParams(
  params: Readonly<Record<string, string>>,
  messages: Messages,
): Record<string, string> {
  const decoded: Record<string, string> = {};

  for (const [key, value] of Object.entries(params)) {
    if (key === '*') {
      decoded[key] = value;
      continue;
    }

    try {
      decoded[key] = decodeURIComponent(value);
    } catch {
      throw new HttpError(400, messages.invalid_path, { code: 'bad_request' });
    }
  }

  return decoded;
}

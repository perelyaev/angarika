import { HttpError } from './errors.js';
import type { Messages } from './messages.js';

/**
 * Декодирует именованные параметры пути один раз, на входе в приложение.
 *
 * Wildcard `*` остаётся сырым: он содержит слэши, и декодирование `%2F`
 * смешало бы сегменты — для файловых хендлеров это прямой path traversal.
 * Битое процентное кодирование — 400, а не 500 из decodeURIComponent
 * в пользовательском коде. NUL отвергается и в именованных, и в wildcard:
 * строка с `\0` не должна доходить до path/fs-кода.
 */
export function decodeParams(
  params: Readonly<Record<string, string>>,
  messages: Messages,
): Record<string, string> {
  const decoded: Record<string, string> = {};

  for (const [key, value] of Object.entries(params)) {
    if (key === '*') {
      if (value.includes('\0') || /%00/iu.test(value)) {
        throw new HttpError(400, messages.invalid_path, { code: 'bad_request' });
      }
      decoded[key] = value;
      continue;
    }

    try {
      const decodedValue = decodeURIComponent(value);
      if (decodedValue.includes('\0')) {
        throw new HttpError(400, messages.invalid_path, { code: 'bad_request' });
      }
      decoded[key] = decodedValue;
    } catch {
      throw new HttpError(400, messages.invalid_path, { code: 'bad_request' });
    }
  }

  return decoded;
}

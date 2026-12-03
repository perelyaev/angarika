/**
 * Base64url — кодирование без padding, как в JWT (RFC 4648 §5).
 *
 * Живёт в ядре, а не в auth-пакете: это не криптография, а общий кодек
 * (пригодится cookie-парсеру и другим форматам), и «ноль node:* в auth»
 * остаётся честным. Ручная реализация — без btoa/atob и без зависимостей.
 */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

const LOOKUP = new Int16Array(128).fill(-1);
for (let index = 0; index < ALPHABET.length; index += 1) {
  LOOKUP[ALPHABET.charCodeAt(index)] = index;
}

export function encodeBase64Url(bytes: Uint8Array): string {
  let output = '';

  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] ?? 0;
    const second = bytes[index + 1];
    const third = bytes[index + 2];

    output += ALPHABET.charAt(first >> 2);
    output += ALPHABET.charAt(((first & 0b11) << 4) | ((second ?? 0) >> 4));

    if (second === undefined) break;
    output += ALPHABET.charAt(((second & 0b1111) << 2) | ((third ?? 0) >> 6));

    if (third === undefined) break;
    output += ALPHABET.charAt(third & 0b111111);
  }

  return output;
}

/** null — не base64url: символы вне алфавита, padding или невозможная длина. */
export function decodeBase64Url(value: string): Uint8Array | null {
  // Длина 4n+1 невозможна для base64.
  if (value.length % 4 === 1) return null;

  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;

  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    const decoded = code < 128 ? LOOKUP[code] : undefined;

    if (decoded === undefined || decoded < 0) return null;

    buffer = (buffer << 6) | decoded;
    bits += 6;

    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }

  // Неканонические остатки: "AB" и "AC" декодируются в один байт, то есть
  // у одних и тех же байт было бы несколько текстовых представлений.
  // Отвергаем — у подписи должно быть ровно одно представление.
  if (bits > 0 && (buffer & ((1 << bits) - 1)) !== 0) return null;

  return Uint8Array.from(bytes);
}

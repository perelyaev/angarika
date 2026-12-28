/**
 * HTML-рендерер без фреймворка (R5).
 *
 * `html` по умолчанию экранирует все интерполяции; доверенная разметка
 * проходит только через явный `raw(...)`. Рендерер не знает про React и не
 * тянет DOM-типы — подходит для SSG, писем и HTML-страниц.
 */

const HTML_BRAND = Symbol.for('angarika.html');

export interface Html {
  readonly [HTML_BRAND]: true;
  readonly value: string;
}

const DEFAULT_SAFE_PROTOCOLS = ['http:', 'https:', 'mailto:'] as const;

export interface SafeUrlOptions {
  /** Дополнительные разрешённые схемы (например, `tel:`). */
  readonly protocols?: readonly string[];
}

/**
 * Проверяет URL перед вставкой в `href`/`src`. Относительные пути
 * разрешаются от безопасного базового URL; `javascript:`, `data:` и
 * управляющие символы отвергаются.
 */
export function safeUrl(value: string, options: SafeUrlOptions = {}): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError('safeUrl: ожидается непустая строка');
  }
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 31 || code === 127) {
      throw new TypeError('safeUrl: URL содержит управляющие символы');
    }
  }
  const trimmed = value.trim();
  let url: URL;
  try {
    url = new URL(trimmed, 'http://angarika.local');
  } catch {
    throw new TypeError(`safeUrl: невалидный URL ${JSON.stringify(value)}`);
  }
  const allowed = new Set([...DEFAULT_SAFE_PROTOCOLS, ...(options.protocols ?? [])]);
  if (!allowed.has(url.protocol)) {
    throw new TypeError(`safeUrl: схема ${url.protocol} запрещена`);
  }
  return trimmed;
}

/** Доверенный HTML-фрагмент: не экранируется при вставке. */
export function raw(value: string): Html {
  if (typeof value !== 'string') {
    throw new TypeError('raw: ожидается строка');
  }
  return { [HTML_BRAND]: true, value };
}

/** Экранирование текста в HTML. */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, (char) => {
    switch (char) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

/**
 * Тег-шаблон: литералы остаются как есть, значения экранируются.
 * `Html` вставляется без экранирования, массивы склеиваются, `null`,
 * `undefined` и `false` дают пустую строку.
 */
export function html(strings: TemplateStringsArray, ...values: readonly unknown[]): Html {
  let value = strings[0] ?? '';

  for (const [index, item] of values.entries()) {
    value += renderValue(item);
    value += strings[index + 1] ?? '';
  }

  return raw(value);
}

/** Приводит `Html`/значение/массив к строке с экранированием. */
export function renderHtml(value: unknown): string {
  return renderValue(value);
}

function renderValue(value: unknown, seen: Set<unknown> = new Set<unknown>()): string {
  if (isHtml(value)) return value.value;
  if (value === null || value === undefined || value === false) return '';
  if (Array.isArray(value)) {
    if (seen.has(value)) throw new TypeError('html: циклический массив');
    seen.add(value);
    const rendered = value.map((item) => renderValue(item, seen)).join('');
    seen.delete(value);
    return rendered;
  }
  if (typeof value === 'string') return escapeHtml(value);
  if (typeof value === 'number' || typeof value === 'bigint') return escapeHtml(String(value));
  if (typeof value === 'boolean') return value ? 'true' : '';
  throw new TypeError('html: объект нельзя вставить в разметку; используйте raw() или html``');
}

function isHtml(value: unknown): value is Html {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { [HTML_BRAND]?: unknown })[HTML_BRAND] === true &&
    typeof (value as { value?: unknown }).value === 'string'
  );
}

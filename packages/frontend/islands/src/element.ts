import { escapeAttribute } from './escape.js';

export interface IslandElementOptions {
  /** Имя острова в реестре (`Counter`). */
  readonly name: unknown;
  /** Props: плоский JSON-объект, сериализуется в `data-props`. */
  readonly props?: Record<string, unknown>;
  /** Доверенный HTML (например, SSR-разметка острова); по умолчанию пусто. */
  readonly trustedChildren?: string;
}

/**
 * Серверная разметка острова: `<div data-island="Counter" data-props="...">`.
 *
 * Несериализуемые значения (функции, Symbol, undefined, NaN/Infinity,
 * циклические ссылки) — `TypeError`: молчаливый `null` в проде недопустим.
 */
export function islandElement(options: IslandElementOptions): string {
  const name = typeof options.name === 'string' ? options.name.trim() : '';
  if (name === '') {
    throw new TypeError('islandElement: name обязателен');
  }

  let attributes = `data-island="${escapeAttribute(name)}"`;

  if (options.props !== undefined) {
    let json: string;
    try {
      json = serializeProps(options.props);
    } catch (error) {
      throw new TypeError(`islandElement: props острова «${name}» не сериализуются`, {
        cause: error,
      });
    }
    attributes += ` data-props="${escapeAttribute(json)}"`;
  }

  return `<div ${attributes}>${options.trustedChildren ?? ''}</div>`;
}

function serializeProps(props: Record<string, unknown>): string {
  if (Array.isArray(props)) {
    throw new TypeError('props должны быть объектом, а не массивом');
  }
  for (const key of Reflect.ownKeys(props)) {
    if (typeof key === 'symbol') throw new TypeError('Symbol-ключи в props не сериализуются');
  }

  return JSON.stringify(props, (_key, value: unknown) => {
    if (typeof value === 'function' || typeof value === 'symbol' || value === undefined) {
      throw new TypeError('несериализуемое значение');
    }
    if (typeof value === 'number' && !Number.isFinite(value)) {
      throw new TypeError('NaN/Infinity в props не сериализуются');
    }
    return value;
  });
}

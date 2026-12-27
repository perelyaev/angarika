import { escapeAttribute } from './escape.js';

export interface IslandElementOptions {
  /** Имя острова в реестре (`Counter`). */
  readonly name: string;
  /** Props: сериализуются в `data-props` и экранируются для атрибута. */
  readonly props?: Record<string, unknown>;
  /** Дочерний HTML (например, SSR-разметка острова); по умолчанию пусто. */
  readonly children?: string;
}

/**
 * Серверная разметка острова.
 *
 * `props` должны быть JSON-сериализуемыми; несериализуемые значения (функции,
 * BigInt, циклические ссылки) — `TypeError`, а не молчаливый `null`.
 */
export function islandElement(options: IslandElementOptions): string {
  const { name } = options;
  if (typeof name !== 'string' || name.trim() === '') {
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

  const children = options.children ?? '';
  return `<div ${attributes}>${children}</div>`;
}

/** JSON props; функции/символы/undefined молча теряются — это ошибка. */
function serializeProps(props: Record<string, unknown>): string {
  return JSON.stringify(props, (_key, value: unknown) => {
    if (typeof value === 'function' || typeof value === 'symbol' || value === undefined) {
      throw new TypeError('несериализуемое значение');
    }
    return value;
  });
}

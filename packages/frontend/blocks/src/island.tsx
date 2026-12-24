import { createElement, type ComponentType, type ReactElement } from 'react';

/**
 * Остров: серверный HTML + гидратация на клиенте.
 *
 * `defineIsland` рендерит компонент на сервере и кладёт JSON-props рядом с
 * разметкой; клиентский рантайм `@angarika/blocks/client` находит узел по
 * `data-island`, читает props и вызывает зарегистрированный гидратор.
 * React на клиент не попадает: гидратор — обычная функция DOM.
 */

export interface IslandDefinition<Props extends Record<string, unknown>> {
  /** Стабильное имя острова; совпадает с ключом в карте гидраторов. */
  readonly name: string;
  /** Компонент серверного рендера; на клиенте не используется. */
  readonly component: ComponentType<Props>;
  /** Лимит сериализованных props, по умолчанию 8 КиБ. */
  readonly maxPropsBytes?: number;
}

export interface IslandComponent<Props extends Record<string, unknown>> {
  (props: Props): ReactElement;
  readonly island: { readonly name: string };
}

export const DEFAULT_ISLAND_PROPS_BYTES = 8 * 1024;

const ISLAND_NAME = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/u;

/** Объявляет остров: имя для клиента, серверный компонент и лимит props. */
export function defineIsland<Props extends Record<string, unknown>>(
  definition: IslandDefinition<Props>,
): IslandComponent<Props> {
  if (!ISLAND_NAME.test(definition.name)) {
    throw new TypeError(
      'defineIsland: name должен быть вида quickstart-copy (lowercase, дефисы/точки)',
    );
  }
  if (typeof definition.component !== 'function') {
    throw new TypeError('defineIsland: component должен быть React-компонентом');
  }
  const maxPropsBytes = definition.maxPropsBytes ?? DEFAULT_ISLAND_PROPS_BYTES;
  if (!Number.isSafeInteger(maxPropsBytes) || maxPropsBytes <= 0) {
    throw new TypeError('defineIsland: maxPropsBytes должен быть положительным целым');
  }

  const Island = (props: Props): ReactElement => {
    const serialized = serializeIslandProps(definition.name, props, maxPropsBytes);
    return createElement(
      'div',
      { 'data-island': definition.name, 'data-island-state': 'pending' },
      createElement('script', {
        type: 'application/json',
        'data-island-props': '',
        // Разметка script не экранируется React: `<` заменён на \u003c в serialize.
        dangerouslySetInnerHTML: { __html: serialized },
      }),
      createElement(definition.component, props),
    );
  };
  Island.island = { name: definition.name };
  return Island as IslandComponent<Props>;
}

/**
 * Проверяет, что props сериализуются без потерь, и укладываются в лимит.
 * Молча терять поля нельзя: иначе серверный HTML и клиент получат разные данные.
 */
function serializeIslandProps(name: string, props: unknown, maxPropsBytes: number): string {
  if (!isPlainRecord(props)) {
    throw new TypeError(`Остров ${name}: props должны быть объектом`);
  }
  assertJsonValue(props, [], name, new Set<object>());
  let serialized: string;
  try {
    serialized = JSON.stringify(props);
  } catch {
    throw new TypeError(`Остров ${name}: props не сериализуются в JSON`);
  }
  if (serialized.length > maxPropsBytes) {
    throw new TypeError(
      `Остров ${name}: props больше ${String(maxPropsBytes)} байт — уменьшите payload`,
    );
  }
  // `</script>` внутри строки закрыл бы элемент; `<` в JSON всегда можно
  // записать как \u003c без изменения значения.
  return serialized.replaceAll('<', '\\u003c');
}

function assertJsonValue(
  value: unknown,
  path: readonly (string | number)[],
  name: string,
  active: Set<object>,
): void {
  const where = path.length === 0 ? 'props' : path.join('.');
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError(`Остров ${name}: ${where} — число должно быть конечным`);
    }
    return;
  }
  if (Array.isArray(value)) {
    if (active.has(value)) {
      throw new TypeError(`Остров ${name}: ${where} — циклические данные не сериализуются`);
    }
    active.add(value);
    value.forEach((item, index) => {
      assertJsonValue(item, [...path, index], name, active);
    });
    active.delete(value);
    return;
  }
  if (isPlainRecord(value)) {
    if (active.has(value)) {
      throw new TypeError(`Остров ${name}: ${where} — циклические данные не сериализуются`);
    }
    active.add(value);
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) {
        throw new TypeError(`Остров ${name}: ${where}.${key} === undefined потеряется в JSON`);
      }
      assertJsonValue(item, [...path, key], name, active);
    }
    active.delete(value);
    return;
  }
  throw new TypeError(
    `Остров ${name}: ${where} — допустимы только JSON-значения (без дат, функций, классов)`,
  );
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value) as object | null;
  return prototype === Object.prototype || prototype === null;
}

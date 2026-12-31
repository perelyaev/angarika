import { createElement, type ReactNode } from 'react';
import { createServerAction, isServerActionRef } from './server-action.js';

/**
 * Сериализация пропсов клиентского компонента.
 *
 * JSON не умеет React-элементы: они теряют тип и children. Здесь host-элементы
 * (`div`, `span`, …), даты и вложенные объекты кодируются в тегированный JSON,
 * который восстанавливает `deserializeClientProps` на клиенте.
 *
 * Клиентские компоненты внутри children не поддерживаются: их тип — функция,
 * а не строка. Такая граница требует Flight.
 */
const TAG = '__angarika';
const ELEMENT_SYMBOLS = new Set([
  Symbol.for('react.element'),
  Symbol.for('react.transitional.element'),
]);

interface TaggedDate {
  readonly [TAG]: 'date';
  readonly value: string;
}

interface TaggedElement {
  readonly [TAG]: 'element';
  readonly type: string;
  readonly key: string | null;
  readonly props: Record<string, unknown>;
  readonly children: readonly unknown[];
}

export function serializeClientProps(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
      throw new TypeError(
        `Пропсы клиентского компонента: ${typeof value} не сериализуется. ` +
          'Передавайте данные и host-элементы, не функции.',
      );
    }
    return value;
  }

  if (Array.isArray(value)) return value.map((item) => serializeClientProps(item));

  if (isServerActionRef(value)) {
    return { [TAG]: 'action', name: value.name };
  }

  if (value instanceof Date) {
    return { [TAG]: 'date', value: value.toISOString() } satisfies TaggedDate;
  }

  const element = value as {
    readonly $$typeof?: symbol;
    readonly type?: unknown;
    readonly key?: string | null;
    readonly props?: Record<string, unknown>;
  };
  if (element.$$typeof !== undefined && ELEMENT_SYMBOLS.has(element.$$typeof)) {
    if (typeof element.type !== 'string') {
      throw new TypeError(
        'Пропсы клиентского компонента: children с React-компонентом не сериализуются. ' +
          'Используйте host-элементы; клиентские компоненты в children требуют Flight.',
      );
    }

    const props: Record<string, unknown> = {};
    const rawProps = element.props ?? {};
    for (const [key, prop] of Object.entries(rawProps)) {
      if (key === 'children') continue;
      props[key] = serializeClientProps(prop);
    }

    return {
      [TAG]: 'element',
      type: element.type,
      key: element.key ?? null,
      props,
      children: serializeChildren(rawProps.children),
    } satisfies TaggedElement;
  }

  const prototype = Object.getPrototypeOf(value) as object | null;
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(
      `Пропсы клиентского компонента: ${value.constructor.name} не сериализуется. ` +
        'Используйте plain object, Date и host-элементы.',
    );
  }

  const result: Record<string, unknown> = {};
  for (const [key, prop] of Object.entries(value)) {
    result[key] = serializeClientProps(prop);
  }
  return result;
}

function serializeChildren(children: unknown): readonly unknown[] {
  if (children === undefined) return [];
  const list = Array.isArray(children) ? children : [children];
  return list.map((child) => serializeClientProps(child));
}

export function deserializeClientProps(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => deserializeClientProps(item));
  if (value === null || typeof value !== 'object') return value;

  const tagged = value as Record<string, unknown>;
  if (tagged[TAG] === 'action' && typeof tagged.name === 'string') {
    return createServerAction(tagged.name);
  }
  if (tagged[TAG] === 'date' && typeof tagged.value === 'string') {
    return new Date(tagged.value);
  }

  if (tagged[TAG] === 'element' && typeof tagged.type === 'string') {
    const children = Array.isArray(tagged.children)
      ? (tagged.children as readonly unknown[]).map((child) => deserializeClientProps(child))
      : [];
    const props: Record<string, unknown> = {};
    const rawProps =
      typeof tagged.props === 'object' && tagged.props !== null
        ? (tagged.props as Record<string, unknown>)
        : {};
    for (const [key, prop] of Object.entries(rawProps)) {
      props[key] = deserializeClientProps(prop);
    }
    if (typeof tagged.key === 'string') props.key = tagged.key;
    return createElement(tagged.type, props, ...(children as ReactNode[]));
  }

  const result: Record<string, unknown> = {};
  for (const [key, prop] of Object.entries(value)) {
    result[key] = deserializeClientProps(prop);
  }
  return result;
}

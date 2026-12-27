import { escapeAttribute } from './escape.js';

/**
 * Доменный контракт острова, без DOM-типов: серверный пакет не должен
 * тянуть `lib.dom` в проекты без браузера.
 */
export interface IslandElementLike {
  getAttribute(name: string): string | null;
}

export interface IslandContainerLike {
  querySelectorAll(selector: string): ArrayLike<IslandElementLike>;
}

/** Атрибут с именем острова в реестре. */
export const ISLAND_ATTRIBUTE = 'data-island';

/** Атрибут с JSON-props (экранированный JSON без одинарных кавычек). */
export const ISLAND_PROPS_ATTRIBUTE = 'data-props';

export type IslandProps = Readonly<Record<string, unknown>>;

/** Компонент острова: получает props и элемент, куда он смонтирован. */
export type IslandComponent = (props: IslandProps, element: IslandElementLike) => unknown;

/** Реестр островов: имя (`Counter`) → компонент. */
export type IslandRegistry = Readonly<Record<string, IslandComponent>>;

export interface MountIslandsOptions {
  /** Где искать острова; по умолчанию `document`. */
  readonly root?: IslandContainerLike;
  /** Не монтировать повторно уже смонтированные узлы; по умолчанию да. */
  readonly once?: boolean;
  /** Куда сообщать об ошибках острова; без него ошибки игнорируются. */
  readonly onError?: (message: string, cause?: unknown) => void;
}

export interface IslandMountResult {
  /** Сколько островов смонтировано в этом вызове. */
  readonly mounted: number;
  /** Ошибки: неизвестное имя, битые props, исключение компонента. */
  readonly errors: readonly string[];
}

/**
 * Находит острова и монтирует их из реестра.
 *
 * Возвращает `{ mounted, errors }`. Неизвестное имя, битые props и падение
 * компонента не ломают остальные острова и попадают в `onError`.
 */
export function mountIslands(
  registry: IslandRegistry,
  options: MountIslandsOptions = {},
): IslandMountResult {
  const root = resolveRoot(options.root);
  const errors: string[] = [];
  if (root === null) return { mounted: 0, errors };

  const report = options.onError ?? ((): void => undefined);
  const reportError = (message: string, cause?: unknown): void => {
    errors.push(message);
    report(message, cause);
  };

  let mounted = 0;
  for (const node of Array.from(root.querySelectorAll(`[${ISLAND_ATTRIBUTE}]`))) {
    if (options.once !== false && mountedNodes.has(node)) continue;

    const name = node.getAttribute(ISLAND_ATTRIBUTE)?.trim();
    if (name === undefined || name === '') continue;

    if (!Object.hasOwn(registry, name)) {
      reportError(`islands: остров «${name}» не найден в реестре`);
      continue;
    }
    const component = registry[name];
    if (typeof component !== 'function') {
      reportError(`islands: реестр для «${name}» содержит не функцию`);
      continue;
    }

    const props = readProps(node, name, reportError);
    if (props === null) continue;

    try {
      component(props, node);
      mountedNodes.add(node);
      mounted += 1;
    } catch (error) {
      reportError(`islands: остров «${name}» упал при монтировании`, error);
    }
  }

  return { mounted, errors };
}

const mountedNodes = new WeakSet<object>();

function resolveRoot(requested: IslandContainerLike | undefined): IslandContainerLike | null {
  if (requested !== undefined) return requested;
  const document = (globalThis as { document?: IslandContainerLike }).document;
  return document ?? null;
}

function readProps(
  node: IslandElementLike,
  name: string,
  reportError: (message: string, cause?: unknown) => void,
): IslandProps | null {
  const raw = node.getAttribute(ISLAND_PROPS_ATTRIBUTE);
  if (raw === null || raw.trim() === '') return {};

  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as IslandProps;
    }
    reportError(`islands: props острова «${name}» должны быть объектом`);
  } catch {
    reportError(`islands: некорректный data-props у острова «${name}»`);
  }

  return null;
}

/** Реэкспорт для серверной стороны: та же экранировка, что у `data-props`. */
export { escapeAttribute };

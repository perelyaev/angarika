/**
 * Контракт острова: серверная разметка `data-island` + реестр на клиенте.
 *
 * Страница по умолчанию — статический HTML. Интерактив подключается только
 * через острова: загрузчик монтирует компонент по имени из реестра, полной
 * гидратации страницы нет.
 */

/** Атрибут с именем острова в реестре. */
export const ISLAND_ATTRIBUTE = 'data-island';

/** Атрибут с JSON-props (экранированный JSON без одинарных кавычек). */
export const ISLAND_PROPS_ATTRIBUTE = 'data-props';

export type IslandProps = Readonly<Record<string, unknown>>;

/** Компонент острова: получает props и DOM-узел, куда он смонтирован. */
export type IslandComponent = (props: IslandProps, element: Element) => unknown;

/** Реестр островов: имя (`Counter`) → компонент. */
export type IslandRegistry = Readonly<Record<string, IslandComponent>>;

export interface MountIslandsOptions {
  /** Где искать острова; по умолчанию `document`. */
  readonly root?: ParentNode;
  /** Не монтировать повторно уже смонтированные узлы; по умолчанию да. */
  readonly once?: boolean;
  /** Куда сообщать об ошибках острова; без него ошибки игнорируются. */
  readonly onError?: (message: string, cause?: unknown) => void;
}

const MOUNTED = 'angarikaIslandMounted';

/**
 * Находит острова и монтирует их из реестра.
 *
 * Возвращает число смонтированных островов. Неизвестное имя, битые props и
 * падение компонента уходят в `onError` и не ломают остальные острова.
 */
export function mountIslands(registry: IslandRegistry, options: MountIslandsOptions = {}): number {
  const root = resolveRoot(options.root);
  if (root === null) return 0;

  const reportError = options.onError ?? ((): void => undefined);

  let mounted = 0;
  for (const node of Array.from(root.querySelectorAll(`[${ISLAND_ATTRIBUTE}]`))) {
    if (options.once !== false && readFlag(node, MOUNTED)) continue;

    const name = node.getAttribute(ISLAND_ATTRIBUTE);
    if (name === null || name === '') continue;

    const component = registry[name];
    if (component === undefined) {
      reportError(`islands: остров «${name}» не найден в реестре`);
      continue;
    }

    const props = readProps(node, name, reportError);
    if (props === null) continue;

    try {
      component(props, node);
      writeFlag(node, MOUNTED);
      mounted += 1;
    } catch (error) {
      reportError(`islands: остров «${name}» упал при монтировании`, error);
    }
  }

  return mounted;
}

function resolveRoot(requested: ParentNode | undefined): ParentNode | null {
  const document = (globalThis as { document?: ParentNode }).document;
  return requested ?? document ?? null;
}

function readProps(
  node: Element,
  name: string,
  reportError: (message: string, cause?: unknown) => void,
): IslandProps | null {
  const raw = node.getAttribute(ISLAND_PROPS_ATTRIBUTE);
  if (raw === null || raw === '') return {};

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

function readFlag(node: Element, key: string): boolean {
  return (node as unknown as Record<string, unknown>)[key] === true;
}

function writeFlag(node: Element, key: string): void {
  (node as unknown as Record<string, unknown>)[key] = true;
}

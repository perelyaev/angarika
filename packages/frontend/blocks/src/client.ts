/**
 * Клиентский рантайм островов: React не нужен.
 *
 * Сервер (`defineIsland` в `@angarika/blocks/react`) кладёт разметку и
 * JSON-props в узел `[data-island]`. Здесь мы находим такие узлы, читаем props
 * и вызываем гидратор из карты приложения. Ошибка одного острова не ломает
 * страницу: узел помечается `data-island-state="error"`, остальные работают.
 */

export type IslandCleanup = () => void;

export interface IslandApi {
  readonly element: HTMLElement;
  /** Отменяется при `destroy()`; гидратор должен снять обработчики. */
  readonly signal: AbortSignal;
  /** Регистрирует очистку; вызывается в обратном порядке при `destroy()`. */
  onCleanup(cleanup: IslandCleanup): void;
}

export type IslandHandler<Props extends Record<string, unknown>> = (
  root: HTMLElement,
  props: Props,
  api: IslandApi,
) => void;

/** Гидратор в карте: props уже разобраны из JSON, тип знает только автор. */
export type IslandHydrator = IslandHandler<never>;

export interface IslandRuntimeOptions {
  readonly hydrators: Readonly<Record<string, IslandHydrator>>;
  /** Корень поиска; по умолчанию `document`. */
  readonly root?: ParentNode | undefined;
  /** По умолчанию ошибка уходит событием `blocks:island-error` на `document`. */
  readonly onError?: ((error: unknown, name: string, element: Element) => void) | undefined;
}

export interface IslandRuntime {
  /** Гидратирует ещё не обработанные острова, возвращает их число. */
  hydrate(): number;
  /** Вызывает очистки всех гидраторов и отменяет `signal`. */
  destroy(): void;
}

const STATE_ATTRIBUTE = 'data-island-state';
export const ISLAND_ERROR_EVENT = 'blocks:island-error';
export const ISLAND_CLEANUP_ERROR_EVENT = 'blocks:island-cleanup-error';

/** Сохраняет вывод типов у конкретного гидратора и кладёт его в карту. */
export function defineIslandHydrator<Props extends Record<string, unknown>>(
  handler: IslandHandler<Props>,
): IslandHydrator {
  return handler;
}

export function createIslandRuntime(options: IslandRuntimeOptions): IslandRuntime {
  const root = options.root ?? document;
  const controller = new AbortController();
  const cleanups: IslandCleanup[] = [];
  let destroyed = false;

  const report = (error: unknown, name: string, element: Element): void => {
    if (options.onError !== undefined) {
      options.onError(error, name, element);
      return;
    }
    const target = element.ownerDocument;
    target.dispatchEvent(new CustomEvent(ISLAND_ERROR_EVENT, { detail: { name, error } }));
  };

  const fail = (element: HTMLElement, error: unknown, name: string): void => {
    element.setAttribute(STATE_ATTRIBUTE, 'error');
    report(error, name, element);
  };

  return {
    hydrate(): number {
      if (destroyed) return 0;
      let hydrated = 0;
      for (const element of root.querySelectorAll<HTMLElement>('[data-island]')) {
        if (element.getAttribute(STATE_ATTRIBUTE) === 'hydrated') continue;
        const name = element.getAttribute('data-island') ?? '';
        const handler = options.hydrators[name];
        if (handler === undefined) {
          fail(element, new Error(`Нет гидратора для острова ${name}`), name);
          continue;
        }
        let props: Record<string, unknown>;
        try {
          props = readProps(element, name);
        } catch (error) {
          fail(element, error, name);
          continue;
        }
        try {
          handler(element, props as never, {
            element,
            signal: controller.signal,
            onCleanup(cleanup: IslandCleanup): void {
              if (destroyed) {
                runCleanup(cleanup, element.ownerDocument);
                return;
              }
              cleanups.push(cleanup);
            },
          });
          element.setAttribute(STATE_ATTRIBUTE, 'hydrated');
          hydrated += 1;
        } catch (error) {
          fail(element, error, name);
        }
      }
      return hydrated;
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      controller.abort();
      const document = root.ownerDocument ?? globalThis.document;
      for (const cleanup of cleanups.reverse()) {
        runCleanup(cleanup, document);
      }
      cleanups.length = 0;
    },
  };
}

/**
 * Создаёт рантайм и гидратирует страницу: сразу, если DOM уже разобран,
 * иначе по `DOMContentLoaded`. Возвращает функцию очистки.
 */
export function hydrateIslands(options: IslandRuntimeOptions): IslandCleanup {
  const runtime = createIslandRuntime(options);
  const run = (): void => {
    runtime.hydrate();
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', run, { once: true });
  } else {
    run();
  }
  return () => {
    runtime.destroy();
  };
}

function runCleanup(cleanup: IslandCleanup, document: Document): void {
  try {
    cleanup();
  } catch (error) {
    document.dispatchEvent(new CustomEvent(ISLAND_CLEANUP_ERROR_EVENT, { detail: { error } }));
  }
}

function readProps(element: HTMLElement, name: string): Record<string, unknown> {
  const payload = element.querySelector('script[data-island-props]');
  if (payload === null) {
    throw new Error(`Остров ${name}: нет блока JSON-props`);
  }
  const text = payload.textContent;
  if (text.trim() === '') return {};
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`Остров ${name}: props должны быть JSON-объектом`);
  }
  return parsed as Record<string, unknown>;
}

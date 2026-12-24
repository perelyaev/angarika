// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ISLAND_ERROR_EVENT,
  createIslandRuntime,
  defineIslandHydrator,
  hydrateIslands,
} from './client.js';

function mount(html: string): HTMLElement {
  document.body.innerHTML = html;
  const container = document.body.querySelector<HTMLElement>('[data-island]');
  if (container === null) throw new Error('нет острова');
  return container;
}

function islandMarkup(
  name: string,
  props: unknown,
  inner = '<button data-copy hidden>Скопировать</button>',
): string {
  const json = JSON.stringify(props).replaceAll('<', '\\u003c');
  return `<div data-island="${name}" data-island-state="pending"><script type="application/json" data-island-props="">${json}</script>${inner}</div>`;
}

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('createIslandRuntime', () => {
  it('вызывает гидратор с props, помечает узел и возвращает число островов', () => {
    const element = mount(islandMarkup('quickstart-copy', { code: 'npm run dev' }));
    const calls: { root: HTMLElement; props: Record<string, unknown> }[] = [];
    const runtime = createIslandRuntime({
      hydrators: {
        'quickstart-copy': defineIslandHydrator((root, props: { code: string }) => {
          calls.push({ root, props: { code: props.code } });
        }),
      },
    });

    expect(runtime.hydrate()).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.root).toBe(element);
    expect(calls[0]?.props).toEqual({ code: 'npm run dev' });
    expect(element.getAttribute('data-island-state')).toBe('hydrated');

    // Повторный вызов не гидратирует дважды.
    expect(runtime.hydrate()).toBe(0);
    expect(calls).toHaveLength(1);
  });

  it('изолирует ошибки: неизвестный гидратор, битый JSON и падение гидратора', () => {
    document.body.innerHTML = [
      islandMarkup('unknown-island', {}),
      '<div data-island="broken-json" data-island-state="pending"><script type="application/json" data-island-props="">{oops</script><span>ok</span></div>',
      islandMarkup('throws', { value: 1 }),
      islandMarkup('works', { value: 2 }),
    ].join('');
    const errors: string[] = [];
    const runtime = createIslandRuntime({
      hydrators: {
        throws: defineIslandHydrator(() => {
          throw new Error('boom');
        }),
        works: defineIslandHydrator(() => undefined),
      },
      onError: (_error, name) => {
        errors.push(name);
      },
    });

    expect(runtime.hydrate()).toBe(1);
    expect(errors).toEqual(['unknown-island', 'broken-json', 'throws']);
    const states = [...document.querySelectorAll('[data-island]')].map((node) =>
      node.getAttribute('data-island-state'),
    );
    expect(states).toEqual(['error', 'error', 'error', 'hydrated']);
  });

  it('вызывает очистку в обратном порядке и отменяет signal', () => {
    document.body.innerHTML = [islandMarkup('first', {}), islandMarkup('second', {})].join('');
    const order: string[] = [];
    let signal: AbortSignal | undefined;
    const runtime = createIslandRuntime({
      hydrators: {
        first: defineIslandHydrator((_root, _props, api) => {
          signal = api.signal;
          api.onCleanup(() => order.push('first'));
        }),
        second: defineIslandHydrator((_root, _props, api) => {
          api.onCleanup(() => order.push('second'));
        }),
      },
    });

    runtime.hydrate();
    runtime.destroy();
    runtime.destroy();
    expect(order).toEqual(['second', 'first']);
    expect(signal?.aborted).toBe(true);
    expect(runtime.hydrate()).toBe(0);
  });

  it('поддерживает пустые props и поиск внутри заданного корня', () => {
    document.body.innerHTML = `<section id="scope">${islandMarkup('plain', {})}</section>`;
    const scope = document.getElementById('scope');
    if (scope === null) throw new Error('нет scope');
    const seen: unknown[] = [];
    const runtime = createIslandRuntime({
      root: scope,
      hydrators: {
        plain: defineIslandHydrator((_root, props) => {
          seen.push(props);
        }),
      },
    });
    expect(runtime.hydrate()).toBe(1);
    expect(seen).toEqual([{}]);
  });

  it('отправляет событие об ошибке, если onError не задан', () => {
    mount(islandMarkup('missing', {}));
    const events: string[] = [];
    const listener = (event: Event): void => {
      const detail = (event as CustomEvent<{ name: string }>).detail;
      events.push(detail.name);
    };
    document.addEventListener(ISLAND_ERROR_EVENT, listener);
    createIslandRuntime({ hydrators: {} }).hydrate();
    document.removeEventListener(ISLAND_ERROR_EVENT, listener);
    expect(events).toEqual(['missing']);
  });
});

describe('hydrateIslands', () => {
  it('гидратирует сразу, если DOM разобран, и снимает обработчики через cleanup', () => {
    const element = mount(islandMarkup('clicker', { hint: 'ok' }));
    const onClick = vi.fn();
    const destroy = hydrateIslands({
      hydrators: {
        clicker: defineIslandHydrator((root, props: { hint: string }, api) => {
          const button = root.querySelector('button');
          if (button === null) return;
          button.hidden = false;
          button.addEventListener('click', onClick);
          expect(props.hint).toBe('ok');
          api.onCleanup(() => {
            button.removeEventListener('click', onClick);
            button.hidden = true;
          });
        }),
      },
    });

    expect(element.getAttribute('data-island-state')).toBe('hydrated');
    const button = element.querySelector('button');
    if (button === null) throw new Error('нет кнопки');
    expect(button.hidden).toBe(false);
    button.click();
    expect(onClick).toHaveBeenCalledTimes(1);

    destroy();
    expect(button.hidden).toBe(true);
    button.click();
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

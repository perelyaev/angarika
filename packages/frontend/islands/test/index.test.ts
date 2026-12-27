import { describe, expect, it, vi } from 'vitest';
import {
  ISLAND_ATTRIBUTE,
  ISLAND_PROPS_ATTRIBUTE,
  escapeAttribute,
  islandElement,
  mountIslands,
} from '../src/index.js';

interface FakeNode {
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  readonly attributes: Map<string, string>;
}

function node(attributes: Record<string, string>): FakeNode {
  const map = new Map(Object.entries(attributes));
  return {
    attributes: map,
    getAttribute(name) {
      return map.get(name) ?? null;
    },
    setAttribute(name, value) {
      map.set(name, value);
    },
  };
}

function root(nodes: FakeNode[]): ParentNode {
  return {
    querySelectorAll: () => nodes,
  } as unknown as ParentNode;
}

describe('islandElement', () => {
  it('экранирует имя и JSON-props', () => {
    const html = islandElement({ name: 'Counter', props: { start: 0, label: 'a"b<c>' } });

    expect(html).toBe(
      '<div data-island="Counter" data-props="{&quot;start&quot;:0,&quot;label&quot;:&quot;a\\&quot;b&lt;c&gt;&quot;}"></div>',
    );
  });

  it('без props не добавляет data-props и рендерит children', () => {
    expect(islandElement({ name: 'Static', children: '<span>x</span>' })).toBe(
      '<div data-island="Static"><span>x</span></div>',
    );
  });

  it('требует имя и сериализуемые props', () => {
    expect(() => islandElement({ name: '  ' })).toThrow(TypeError);

    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => islandElement({ name: 'Bad', props: cyclic })).toThrow(TypeError);
    expect(() => islandElement({ name: 'Bad', props: { fn: () => 1 } })).toThrow(TypeError);
  });

  it('escapeAttribute заменяет опасные символы', () => {
    expect(escapeAttribute(`<&>"'`)).toBe('&lt;&amp;&gt;&quot;&#39;');
  });
});

describe('mountIslands', () => {
  it('монтирует острова с props и возвращает число', () => {
    const counter = vi.fn();
    const nodes = [
      node({ [ISLAND_ATTRIBUTE]: 'Counter', [ISLAND_PROPS_ATTRIBUTE]: '{"start":5}' }),
      node({ [ISLAND_ATTRIBUTE]: 'Static' }),
    ];

    const mounted = mountIslands({ Counter: counter, Static: vi.fn() }, { root: root(nodes) });

    expect(mounted).toBe(2);
    expect(counter).toHaveBeenCalledWith({ start: 5 }, nodes[0]);
  });

  it('пропускает уже смонтированные узлы', () => {
    const counter = vi.fn();
    const nodes = [node({ [ISLAND_ATTRIBUTE]: 'Counter' })];

    expect(mountIslands({ Counter: counter }, { root: root(nodes) })).toBe(1);
    expect(mountIslands({ Counter: counter }, { root: root(nodes) })).toBe(0);
    expect(counter).toHaveBeenCalledTimes(1);
  });

  it('не падает на неизвестном имени, битом JSON и ошибке компонента', () => {
    const errors: string[] = [];
    const broken = vi.fn(() => {
      throw new Error('boom');
    });
    const nodes = [
      node({ [ISLAND_ATTRIBUTE]: 'Missing' }),
      node({ [ISLAND_ATTRIBUTE]: 'Counter', [ISLAND_PROPS_ATTRIBUTE]: '{bad' }),
      node({ [ISLAND_ATTRIBUTE]: 'Counter', [ISLAND_PROPS_ATTRIBUTE]: '[1,2]' }),
      node({ [ISLAND_ATTRIBUTE]: 'Broken' }),
      node({ [ISLAND_ATTRIBUTE]: 'Counter', [ISLAND_PROPS_ATTRIBUTE]: '{"ok":true}' }),
    ];

    const mounted = mountIslands(
      { Counter: vi.fn(), Broken: broken },
      {
        root: root(nodes),
        onError: (message) => {
          errors.push(message);
        },
      },
    );

    expect(mounted).toBe(1);
    expect(errors).toHaveLength(4);
  });

  it('без root возвращает 0', () => {
    expect(
      mountIslands({ Counter: vi.fn() }, { root: { querySelectorAll: () => [] } as never }),
    ).toBe(0);
  });
});

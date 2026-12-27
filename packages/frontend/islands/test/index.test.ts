import { describe, expect, it, vi } from 'vitest';
import {
  ISLAND_ATTRIBUTE,
  ISLAND_PROPS_ATTRIBUTE,
  escapeAttribute,
  islandElement,
  mountIslands,
  type IslandContainerLike,
  type IslandElementLike,
} from '../src/index.js';

interface FakeNode extends IslandElementLike {
  readonly attributes: Map<string, string>;
}

function node(attributes: Record<string, string>): FakeNode {
  const map = new Map(Object.entries(attributes));
  return {
    attributes: map,
    getAttribute(name) {
      return map.get(name) ?? null;
    },
  };
}

function container(nodes: FakeNode[]): IslandContainerLike {
  return { querySelectorAll: () => nodes };
}

describe('islandElement', () => {
  it('экранирует имя и JSON-props', () => {
    const html = islandElement({ name: 'Counter', props: { start: 0, label: 'a"b<c>' } });

    expect(html).toBe(
      '<div data-island="Counter" data-props="{&quot;start&quot;:0,&quot;label&quot;:&quot;a\\&quot;b&lt;c&gt;&quot;}"></div>',
    );
  });

  it('не даёт вырваться из атрибута', () => {
    const html = islandElement({
      name: 'x" onmouseover="alert(1)',
      props: { '</div>': '<script>' },
    });

    expect(html).not.toContain('onmouseover="alert(1)"');
    expect(html).toContain('&lt;/div&gt;');
  });

  it('нормализует имя и рендерит trustedChildren', () => {
    expect(islandElement({ name: ' Counter ', trustedChildren: '<span>x</span>' })).toBe(
      '<div data-island="Counter"><span>x</span></div>',
    );
  });

  it('отклоняет несериализуемые props', () => {
    expect(() => islandElement({ name: '  ' })).toThrow(TypeError);

    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => islandElement({ name: 'Bad', props: cyclic })).toThrow(TypeError);
    expect(() => islandElement({ name: 'Bad', props: { fn: () => 1 } })).toThrow(TypeError);
    expect(() => islandElement({ name: 'Bad', props: { x: Number.NaN } })).toThrow(TypeError);
    expect(() => islandElement({ name: 'Bad', props: { [Symbol('k')]: 1 } })).toThrow(TypeError);
    expect(() => islandElement({ name: 'Bad', props: [1, 2] as never })).toThrow(TypeError);
  });

  it('escapeAttribute заменяет опасные символы', () => {
    expect(escapeAttribute(`<&>"'`)).toBe('&lt;&amp;&gt;&quot;&#39;');
  });
});

describe('mountIslands', () => {
  it('монтирует острова с props и считает их', () => {
    const counter = vi.fn();
    const nodes = [
      node({ [ISLAND_ATTRIBUTE]: 'Counter', [ISLAND_PROPS_ATTRIBUTE]: '{"start":5}' }),
      node({ [ISLAND_ATTRIBUTE]: 'Static' }),
    ];

    const result = mountIslands({ Counter: counter, Static: vi.fn() }, { root: container(nodes) });

    expect(result).toEqual({ mounted: 2, errors: [] });
    expect(counter).toHaveBeenCalledWith({ start: 5 }, nodes[0]);
  });

  it('не монтирует повторно, кроме once:false', () => {
    const counter = vi.fn();
    const nodes = [node({ [ISLAND_ATTRIBUTE]: 'Counter' })];
    const registry = { Counter: counter };

    expect(mountIslands(registry, { root: container(nodes) }).mounted).toBe(1);
    expect(mountIslands(registry, { root: container(nodes) }).mounted).toBe(0);
    expect(mountIslands(registry, { root: container(nodes), once: false }).mounted).toBe(1);
    expect(counter).toHaveBeenCalledTimes(2);
  });

  it('не берёт острова из цепочки прототипов', () => {
    const nodes = [
      node({ [ISLAND_ATTRIBUTE]: 'constructor' }),
      node({ [ISLAND_ATTRIBUTE]: 'toString' }),
    ];

    const result = mountIslands({}, { root: container(nodes) });

    expect(result.mounted).toBe(0);
    expect(result.errors).toHaveLength(2);
  });

  it('сообщает об ошибках, не ломая остальные острова', () => {
    const broken = vi.fn(() => {
      throw new Error('boom');
    });
    const nodes = [
      node({ [ISLAND_ATTRIBUTE]: 'Missing' }),
      node({ [ISLAND_ATTRIBUTE]: 'Counter', [ISLAND_PROPS_ATTRIBUTE]: '{bad' }),
      node({ [ISLAND_ATTRIBUTE]: 'Counter', [ISLAND_PROPS_ATTRIBUTE]: '[1,2]' }),
      node({ [ISLAND_ATTRIBUTE]: 'Broken' }),
      node({ [ISLAND_ATTRIBUTE]: 'Counter', [ISLAND_PROPS_ATTRIBUTE]: '   ' }),
    ];
    const reported: string[] = [];

    const result = mountIslands(
      { Counter: vi.fn(), Broken: broken },
      { root: container(nodes), onError: (message) => reported.push(message) },
    );

    expect(result.mounted).toBe(1);
    expect(result.errors).toHaveLength(4);
    expect(reported).toEqual(result.errors);
  });

  it('в Node без document возвращает 0', () => {
    expect(mountIslands({ Counter: vi.fn() })).toEqual({ mounted: 0, errors: [] });
  });
});

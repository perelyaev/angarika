// @vitest-environment node
import { createElement } from 'react';
import type { ReactElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { deserializeClientProps, serializeClientProps } from './client-props.js';

interface RestoredProps {
  readonly title: string;
  readonly children: ReactElement;
  readonly at: Date;
  readonly nested: { readonly list: readonly number[] };
}

describe('client props serialization', () => {
  it('сохраняет host-элементы, Date и вложенные объекты', () => {
    const at = new Date('2026-01-02T03:04:05.000Z');
    const serialized = serializeClientProps({
      title: 'hello',
      children: createElement('span', { className: 'tag' }, 'child'),
      at,
      nested: { list: [1, 2] },
    });

    const restored = deserializeClientProps(serialized) as RestoredProps;
    expect(restored.title).toBe('hello');
    expect(restored.at).toBeInstanceOf(Date);
    expect(restored.at.toISOString()).toBe(at.toISOString());
    expect(restored.nested.list).toEqual([1, 2]);
    expect(renderToString(restored.children)).toBe('<span class="tag">child</span>');
  });

  it('запрещает функции и компоненты в children', () => {
    expect(() => serializeClientProps({ onClick: () => undefined })).toThrow(/не сериализуется/u);
    expect(() =>
      serializeClientProps({ children: createElement(() => createElement('b', null, 'x')) }),
    ).toThrow(/Flight/u);
  });
});

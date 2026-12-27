import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { createReactRenderer } from './renderer.js';

describe('createReactRenderer', () => {
  it('рендерит React-элемент в HTML', async () => {
    const renderer = createReactRenderer();

    const html = await renderer.render(createElement('div', null, 'hello'));
    expect(html).toContain('<div>hello</div>');
  });

  it('принимает замену render-функции', async () => {
    const renderer = createReactRenderer((element) => `kind:${element.type as string}`);

    const html = await renderer.render(createElement('span'));
    expect(html).toBe('kind:span');
  });

  it('принимает async render и отклоняет нестроку', async () => {
    const renderer = createReactRenderer((element) =>
      Promise.resolve(`async:${element.type as string}`),
    );
    await expect(renderer.render(createElement('b'))).resolves.toBe('async:b');

    const broken = createReactRenderer((() => 42) as unknown as () => string);
    expect(() => broken.render(createElement('b'))).toThrow(TypeError);
  });
});

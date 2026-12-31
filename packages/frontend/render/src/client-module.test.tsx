// @vitest-environment node
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ClientModule } from './client-module.js';

describe('ClientModule', () => {
  it('рендерит placeholder с id и JSON-пропсами', () => {
    const html = renderToString(
      createElement(ClientModule, {
        id: 'widgets/counter',
        props: { start: 3, children: createElement('span', null, 'kid') },
        fallback: createElement('span', null, 'fallback'),
      }),
    );

    expect(html).toContain('data-client-module="widgets/counter"');
    expect(html).toContain('&quot;__angarika&quot;:&quot;element&quot;');
    expect(html).toContain('&quot;start&quot;:3');
    expect(html).toContain('fallback');
  });
});

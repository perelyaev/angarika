// @vitest-environment jsdom
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRscNavigation } from './rsc-client.js';

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const PAYLOAD_SCRIPT = `
const React = require('react');
const { createClientModuleProxy, renderToReadableStream } = require('react-server-dom-webpack/server');
(async () => {
  const Counter = createClientModuleProxy('widgets/counter');
  const element = React.createElement('main', null, React.createElement(Counter.default, { start: 2 }));
  const url = '/client/widgets/counter.js';
  const stream = await renderToReadableStream(element, { 'widgets/counter': { id: url, chunks: [url], name: '*' } });
  const reader = stream.getReader();
  const chunks = [];
  for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); }
  process.stdout.write(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('base64'));
})();
`;

function flightPayload(): Uint8Array {
  const output = execFileSync(
    process.execPath,
    ['--conditions=react-server', '-e', PAYLOAD_SCRIPT],
    {
      cwd: PACKAGE_ROOT,
      encoding: 'utf8',
    },
  );
  return Buffer.from(output.trim(), 'base64');
}

describe('RSC-router: нативные client references', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="app">old</div>';
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('декодирует Flight через client.browser и рендерит клиентский компонент', async () => {
    const payload = flightPayload();
    vi.spyOn(window, 'fetch').mockResolvedValue(
      new Response(payload as BodyInit, {
        status: 200,
        headers: { 'content-type': 'text/x-component; charset=utf-8' },
      }),
    );

    const container = document.querySelector('#app');
    if (container === null) throw new Error('нет контейнера');
    const loader = vi.fn(() =>
      Promise.resolve({
        default: (props: { readonly start?: number }) =>
          createElement('button', null, `counter:${String(props.start)}`),
      }),
    );

    const navigation = mountRscNavigation({
      container,
      clientModules: { 'widgets/counter': '/client/widgets/counter.js' },
      clientLoader: loader,
    });

    try {
      await navigation.navigate('/rsc-client');
      await vi.waitFor(() => {
        expect(container.textContent).toContain('counter:2');
      });
      expect(loader).toHaveBeenCalledWith('/client/widgets/counter.js');
      expect(window.location.pathname).toBe('/rsc-client');
    } finally {
      navigation.destroy();
    }
  });
});

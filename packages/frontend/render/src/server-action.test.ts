// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deserializeClientProps, serializeClientProps } from './client-props.js';
import { isServerActionRef, serverAction } from './server-action.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('server action refs', () => {
  it('создаёт и распознаёт ссылку', () => {
    const ref = serverAction('save');
    expect(isServerActionRef(ref)).toBe(true);
    expect(isServerActionRef({ name: 'save' })).toBe(false);
    expect(() => serverAction('  ')).toThrow(TypeError);
  });

  it('переживает сериализацию как тег', () => {
    const serialized = serializeClientProps({ onSave: serverAction('save') });
    expect(serialized).toEqual({ onSave: { __angarika: 'action', name: 'save' } });

    const restored = deserializeClientProps(serialized) as {
      readonly onSave: (formData?: FormData) => Promise<Response>;
    };
    expect(typeof restored.onSave).toBe('function');
  });

  it('вызывает action POST-ом на текущий путь', async () => {
    const fetchMock = vi.spyOn(window, 'fetch').mockResolvedValue(new Response('ok'));
    const restored = deserializeClientProps({
      onSave: { __angarika: 'action', name: 'save' },
    }) as { readonly onSave: (formData?: FormData) => Promise<Response> };

    const form = new FormData();
    form.set('title', 'Hello');
    await restored.onSave(form);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain(window.location.pathname);
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('same-origin');
    expect((init.body as FormData).get('$action')).toBe('save');
    expect((init.body as FormData).get('title')).toBe('Hello');
  });
});

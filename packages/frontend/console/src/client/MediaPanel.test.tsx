// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AdminMediaItem, AdminMediaPanelDescriptor } from '@angarika/admin';
import { AdminClient } from './api.js';
import { MediaPanel } from './MediaPanel.js';

const panel: AdminMediaPanelDescriptor = {
  kind: 'media',
  id: 'media',
  title: 'Медиа',
  capability: 'media.read',
  order: 400,
  commands: { list: 'media.list', upload: 'media.upload', delete: 'media.delete' },
  accept: ['image/png', 'image/jpeg'],
  maxBytes: 5 * 1024 * 1024,
};

interface Backend {
  readonly client: AdminClient;
  readonly calls: { id: string; body: Record<string, unknown> }[];
  items: AdminMediaItem[];
}

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function createBackend(): Backend {
  const items: AdminMediaItem[] = [
    {
      id: 'existing-image-0001',
      filename: 'logo.png',
      contentType: 'image/png',
      bytes: 68,
      createdAt: '2026-12-24T09:00:00.000Z',
      createdBy: 'owner',
      url: '/media/existing-image-0001',
    },
  ];
  const calls: Backend['calls'] = [];
  const ok = (data: unknown): Response =>
    new Response(JSON.stringify({ ok: true, apiVersion: 1, data }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  const fetchImpl: typeof fetch = async (input, init) => {
    await Promise.resolve();
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const id = decodeURIComponent(url.split('/api/commands/')[1] ?? '');
    const body: Record<string, unknown> =
      typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    calls.push({ id, body });
    if (id === 'media.list') return ok({ items: items.map((item) => ({ ...item })) });
    if (id === 'media.upload') {
      const item: AdminMediaItem = {
        id: 'uploaded-image-0002',
        filename: String(body.filename),
        contentType: 'image/png',
        bytes: Buffer.from(String(body.dataBase64), 'base64').length,
        createdAt: '2026-12-24T10:00:00.000Z',
        createdBy: 'owner',
        url: '/media/uploaded-image-0002',
      };
      items.unshift(item);
      return ok(item);
    }
    if (id === 'media.delete') {
      items.splice(
        items.findIndex((item) => item.id === body.id),
        1,
      );
      return ok({ removed: 1 });
    }
    return ok({});
  };
  return {
    client: new AdminClient({ fetch: fetchImpl, baseUrl: 'https://admin.example' }),
    calls,
    items,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('MediaPanel', () => {
  it('показывает список, загружает файл, копирует ссылку и удаляет изображение', async () => {
    const backend = createBackend();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<MediaPanel client={backend.client} panel={panel} onSessionExpired={() => undefined} />);

    expect(await screen.findByText('logo.png')).toBeTruthy();
    expect(screen.getByText('/media/existing-image-0001')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Скопировать ссылку' }));
    expect(await screen.findByText('Ссылка скопирована')).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith('/media/existing-image-0001');

    const file = new File([Buffer.from(PNG_BASE64, 'base64')], 'hero.png', {
      type: 'image/png',
    });
    const input = document.querySelector<HTMLInputElement>('input[type="file"]');
    if (input === null) throw new Error('нет поля загрузки');
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => {
      expect(
        backend.calls.some(
          (call) => call.id === 'media.upload' && call.body.filename === 'hero.png',
        ),
      ).toBe(true);
    });
    expect(await screen.findByText('hero.png')).toBeTruthy();
    const upload = backend.calls.find((call) => call.id === 'media.upload');
    expect(upload?.body.dataBase64).toBe(PNG_BASE64);
    expect(upload?.body.contentType).toBe('image/png');

    fireEvent.click(screen.getByRole('button', { name: 'Удалить logo.png' }));
    await waitFor(() => {
      expect(backend.items).toHaveLength(1);
    });
    expect(backend.calls.some((call) => call.id === 'media.delete')).toBe(true);
    expect(screen.queryByText('logo.png')).toBeNull();
  });

  it('не отправляет файл больше лимита и показывает ошибку', async () => {
    const backend = createBackend();
    render(
      <MediaPanel
        client={backend.client}
        panel={{ ...panel, maxBytes: 10 }}
        onSessionExpired={() => undefined}
      />,
    );
    await screen.findByText('logo.png');

    const file = new File([Buffer.from(PNG_BASE64, 'base64')], 'big.png', {
      type: 'image/png',
    });
    const input = document.querySelector<HTMLInputElement>('input[type="file"]');
    if (input === null) throw new Error('нет поля загрузки');
    fireEvent.change(input, { target: { files: [file] } });

    expect(await screen.findByText('Файл слишком большой')).toBeTruthy();
    expect(backend.calls.some((call) => call.id === 'media.upload')).toBe(false);
  });

  it('в режиме только чтения не даёт загружать и удалять', async () => {
    const backend = createBackend();
    render(
      <MediaPanel
        client={backend.client}
        panel={panel}
        onSessionExpired={() => undefined}
        readOnly
      />,
    );
    expect(await screen.findByText('logo.png')).toBeTruthy();
    expect(screen.getByText('Только чтение')).toBeTruthy();
    const upload = document.querySelector<HTMLInputElement>('input[type="file"]');
    expect(upload?.disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Удалить logo.png' })).toHaveProperty(
      'disabled',
      true,
    );
  });
});

// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AdminBlockCatalogItem, AdminBlocksPanelDescriptor } from '@angarika/admin';
import type { PageDocument } from '@angarika/blocks';
import { BlocksPanel } from './BlocksPanel.js';
import { AdminClient } from './api.js';

const catalog: readonly AdminBlockCatalogItem[] = [
  {
    type: 'page.stack',
    title: 'Стек секций',
    fields: [],
    defaultProps: {},
  },
  {
    type: 'section.features',
    title: 'Возможности',
    fields: [
      { name: 'title', label: 'Заголовок', kind: 'text', required: true, maxLength: 120 },
      {
        name: 'description',
        label: 'Описание',
        kind: 'textarea',
        required: true,
        maxLength: 320,
      },
    ],
    defaultProps: { title: 'Заголовок по умолчанию', description: 'Описание по умолчанию' },
  },
  {
    type: 'section.note',
    title: 'Заметка',
    fields: [
      { name: 'title', label: 'Заголовок', kind: 'text', required: true, maxLength: 120 },
      { name: 'description', label: 'Текст', kind: 'textarea', required: true, maxLength: 320 },
    ],
    defaultProps: { title: 'Новая заметка', description: 'Текст заметки' },
  },
  {
    type: 'ui.image',
    title: 'Изображение',
    fields: [
      { name: 'src', label: 'Ссылка из медиатеки', kind: 'media', required: true },
      { name: 'alt', label: 'Описание', kind: 'text', required: true },
      { name: 'caption', label: 'Подпись', kind: 'text' },
    ],
    defaultProps: { src: '', alt: '', caption: '' },
  },
];

const panel: AdminBlocksPanelDescriptor = {
  kind: 'blocks',
  id: 'blocks',
  title: 'Секции лендинга',
  capability: 'blocks.read',
  order: 300,
  model: 'home',
  catalog,
  previewUrl: 'https://angarika.ru/preview',
  mediaCommand: 'media.list',
  pagePreviewCommand: 'site.preview',
  commands: {
    read: 'blocks.read',
    saveDraft: 'blocks.saveDraft',
    publish: 'blocks.publish',
    rollback: 'blocks.rollback',
    history: 'blocks.history',
    preview: 'blocks.preview',
  },
};

interface FakeBackend {
  readonly client: AdminClient;
  readonly requests: { id: string; body: Record<string, unknown> }[];
  readonly state: {
    document: PageDocument;
    version: number;
    publishedDocument: PageDocument;
    publishedRevisionId: number | null;
    revisions: { id: number; document: PageDocument; isPublished: boolean }[];
  };
}

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

function createBackend(): FakeBackend {
  const initial: PageDocument = {
    contractVersion: 1,
    revision: 0,
    root: {
      id: 'root',
      type: 'page.stack',
      props: {},
      children: [
        {
          id: 'features-1',
          type: 'section.features',
          props: { title: 'Старый заголовок', description: 'Описание' },
        },
      ],
    },
  };
  const state: FakeBackend['state'] = {
    document: clone(initial),
    version: 0,
    publishedDocument: clone(initial),
    publishedRevisionId: null,
    revisions: [],
  };
  const requests: FakeBackend['requests'] = [];
  let nextRevisionId = 1;
  const ok = (data: unknown): Response =>
    new Response(JSON.stringify({ ok: true, apiVersion: 1, data }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  const fail = (status: number, code: string, message: string, issues?: unknown): Response =>
    new Response(
      JSON.stringify({
        ok: false,
        apiVersion: 1,
        error: {
          code,
          message,
          requestId: 'test-request',
          ...(issues === undefined ? {} : { issues }),
        },
      }),
      { status, headers: { 'content-type': 'application/json' } },
    );
  const snapshot = () => ({
    draft: {
      document: clone(state.document),
      version: state.version,
      updatedAt: state.version === 0 ? null : '2026-12-24T00:00:00.000Z',
      updatedBy: state.version === 0 ? null : 'owner',
    },
    published: {
      document: clone(state.publishedDocument),
      revisionId: state.publishedRevisionId,
      publishedAt: state.publishedRevisionId === null ? null : '2026-12-24T00:00:00.000Z',
      publishedBy: state.publishedRevisionId === null ? null : 'owner',
    },
    dirty: JSON.stringify(state.document) !== JSON.stringify(state.publishedDocument),
  });
  const publishRevision = (): void => {
    const id = nextRevisionId;
    nextRevisionId += 1;
    for (const revision of state.revisions) revision.isPublished = false;
    state.revisions.unshift({ id, document: clone(state.document), isPublished: true });
    state.publishedDocument = clone(state.document);
    state.publishedRevisionId = id;
  };

  const fetchImpl: typeof fetch = async (input, init) => {
    await Promise.resolve();
    const rawUrl =
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(rawUrl, 'https://admin.example');
    const body =
      typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    const id = decodeURIComponent(url.pathname.replace('/api/commands/', ''));
    requests.push({ id, body });
    if (id === 'blocks.read') return ok(snapshot());
    if (id === 'media.list') {
      return ok({
        items: [
          {
            id: 'img-0000000000000001',
            url: '/media/img-0000000000000001',
            filename: 'hero.png',
          },
        ],
      });
    }
    if (id === 'blocks.history') return ok(clone(state.revisions));
    if (id === 'blocks.preview') {
      return ok({ token: 'preview-token', expiresAt: '2026-12-24T00:15:00.000Z' });
    }
    if (id === 'site.preview') {
      return ok({
        url: 'https://angarika.ru/preview?token=content-token&blocks=blocks-token',
        expiresAt: '2026-12-24T00:15:00.000Z',
      });
    }
    if (id === 'blocks.saveDraft') {
      if (body.expectedVersion !== state.version) {
        return fail(409, 'conflict', 'Черновик секций уже изменён в другой вкладке');
      }
      state.document = clone(body.document as PageDocument);
      state.version += 1;
      return ok(snapshot());
    }
    if (id === 'blocks.publish') {
      if (body.expectedVersion !== state.version) {
        return fail(409, 'conflict', 'Черновик секций уже изменён в другой вкладке');
      }
      publishRevision();
      state.version += 1;
      return ok(snapshot());
    }
    return fail(404, 'not_found', 'Неизвестная команда');
  };

  return {
    client: new AdminClient({ fetch: fetchImpl, baseUrl: 'https://admin.example' }),
    requests,
    state,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('BlocksPanel', () => {
  it('меняет поля, добавляет и переставляет секции, публикует и открывает предпросмотр', async () => {
    const backend = createBackend();
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
    render(
      <BlocksPanel client={backend.client} panel={panel} onSessionExpired={() => undefined} />,
    );

    const title = await screen.findByDisplayValue('Старый заголовок');
    fireEvent.change(title, { target: { value: 'Новый заголовок' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить черновик' }));
    expect(await screen.findByText('Черновик секций сохранён')).toBeTruthy();
    expect(backend.state.document.root.children?.[0]?.props.title).toBe('Новый заголовок');

    fireEvent.change(screen.getByLabelText('Добавить секцию'), {
      target: { value: 'section.note' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Добавить в конец' }));
    expect(await screen.findByText('2. Заметка')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Переместить Возможности вниз' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить черновик' }));
    await waitFor(() => {
      expect(backend.state.document.root.children?.map((node) => node.type)).toEqual([
        'section.note',
        'section.features',
      ]);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Удалить Заметка' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить черновик' }));
    await waitFor(() => {
      expect(backend.state.document.root.children?.map((node) => node.id)).toEqual(['features-1']);
    });

    const refreshedTitle = screen.getByDisplayValue('Новый заголовок');
    fireEvent.change(refreshedTitle, { target: { value: 'Опубликованный заголовок' } });
    fireEvent.click(screen.getByRole('button', { name: 'Опубликовать' }));
    expect(await screen.findByText(/Ревизия #1 теперь на публичном сайте/)).toBeTruthy();
    expect(backend.state.publishedRevisionId).toBe(1);
    expect(backend.state.publishedDocument.root.children?.[0]?.props.title).toBe(
      'Опубликованный заголовок',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Предпросмотр' }));
    await waitFor(() => {
      expect(openSpy).toHaveBeenCalledTimes(1);
    });
    expect(openSpy.mock.calls[0]?.[0]).toBe('https://angarika.ru/preview?token=preview-token');
    expect(backend.requests.filter((request) => request.id === 'blocks.publish')).toHaveLength(1);
    expect(
      backend.requests.filter((request) => request.id === 'blocks.saveDraft').length,
    ).toBeGreaterThanOrEqual(3);

    fireEvent.click(screen.getByRole('button', { name: 'Сравнить' }));
    expect(await screen.findByText('Изменения секций при откате к ревизии #1')).toBeTruthy();
    expect(screen.getByText('Отличий нет')).toBeTruthy();
  });

  it('выбирает изображение из медиатеки вместо ручного URL', async () => {
    const backend = createBackend();
    render(
      <BlocksPanel client={backend.client} panel={panel} onSessionExpired={() => undefined} />,
    );

    await screen.findByDisplayValue('Старый заголовок');
    fireEvent.change(screen.getByLabelText('Добавить секцию'), {
      target: { value: 'ui.image' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Добавить в конец' }));

    const picker = await screen.findByLabelText(/Ссылка из медиатеки/u);
    expect(await screen.findByRole('option', { name: 'hero.png' })).toBeTruthy();
    fireEvent.change(picker, { target: { value: '/media/img-0000000000000001' } });
    expect(document.querySelector('.console-media-preview')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Сохранить черновик' }));
    await waitFor(() => {
      expect(backend.state.document.root.children?.[1]?.props.src).toBe(
        '/media/img-0000000000000001',
      );
    });
    expect(backend.requests.some((request) => request.id === 'media.list')).toBe(true);
  });

  it('в режиме только чтения показывает предупреждение и блокирует сохранение', async () => {
    const backend = createBackend();
    render(
      <BlocksPanel
        client={backend.client}
        panel={panel}
        onSessionExpired={() => undefined}
        readOnly
      />,
    );
    expect(await screen.findByText('Только чтение')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Сохранить черновик' })).toHaveProperty(
      'disabled',
      true,
    );
  });

  it('открывает цельный предпросмотр страницы отдельной командой', async () => {
    const backend = createBackend();
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
    render(
      <BlocksPanel client={backend.client} panel={panel} onSessionExpired={() => undefined} />,
    );
    await screen.findByDisplayValue('Старый заголовок');
    fireEvent.click(screen.getByRole('button', { name: 'Страница целиком' }));
    await waitFor(() => {
      expect(openSpy).toHaveBeenCalledTimes(1);
    });
    expect(openSpy.mock.calls[0]?.[0]).toBe(
      'https://angarika.ru/preview?token=content-token&blocks=blocks-token',
    );
    expect(backend.requests.some((request) => request.id === 'site.preview')).toBe(true);
  });
});

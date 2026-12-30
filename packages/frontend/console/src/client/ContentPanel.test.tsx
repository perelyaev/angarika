// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AdminContentField, AdminContentPanelDescriptor } from '@angarika/admin';
import { ContentPanel } from './ContentPanel.js';
import { AdminClient } from './api.js';

const defaults = {
  heroLead: 'Исходный лид',
  heroDescription: 'Исходное описание',
};

const fields: readonly AdminContentField[] = [
  {
    key: 'heroLead',
    label: 'Главный текст',
    description: 'Первый абзац',
    kind: 'textarea',
    required: true,
    maxLength: 320,
  },
  {
    key: 'heroDescription',
    label: 'Дополнительный текст',
    kind: 'text',
    required: true,
    maxLength: 320,
  },
];

const panel: AdminContentPanelDescriptor = {
  kind: 'content',
  id: 'content',
  title: 'Лендинг',
  capability: 'content.read',
  order: 200,
  model: 'home',
  fields,
  previewUrl: 'https://angarika.ru/preview',
  commands: {
    read: 'content.read',
    saveDraft: 'content.saveDraft',
    publish: 'content.publish',
    rollback: 'content.rollback',
    history: 'content.history',
    preview: 'content.preview',
    cancelSchedule: 'content.cancelSchedule',
  },
};

interface DraftState {
  values: Record<string, string>;
  version: number;
  updatedAt: string | null;
  updatedBy: string | null;
}

interface PublishedState {
  values: Record<string, string>;
  revisionId: number | null;
  publishedAt: string | null;
  publishedBy: string | null;
}

interface Revision {
  id: number;
  values: Record<string, string>;
  createdAt: string;
  createdBy: string;
  comment?: string;
  sourceRevisionId?: number;
  isPublished: boolean;
  isScheduled: boolean;
}

interface PagePublication {
  readonly id: number;
  readonly createdAt: string;
  readonly createdBy: string;
  readonly note?: string;
  readonly contentRevisionId: number;
  readonly blocksRevisionId: number;
}

interface FakeContentBackend {
  readonly client: AdminClient;
  readonly requests: { id: string; body: Record<string, unknown> }[];
  readonly state: {
    draft: DraftState;
    published: PublishedState;
    scheduled: { revisionId: number; publishAt: string; createdBy: string } | null;
    dirty: boolean;
    revisions: Revision[];
  };
}

function createContentBackend(): FakeContentBackend {
  const state: FakeContentBackend['state'] = {
    draft: { values: { ...defaults }, version: 0, updatedAt: null, updatedBy: null },
    published: {
      values: { ...defaults },
      revisionId: null,
      publishedAt: null,
      publishedBy: null,
    },
    dirty: false,
    scheduled: null,
    revisions: [],
  };
  const requests: { id: string; body: Record<string, unknown> }[] = [];
  let nextRevisionId = 1;
  let nextPublicationId = 1;
  const pagePublications: PagePublication[] = [];
  const at = '2026-12-23T12:00:00.000Z';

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
    draft: { ...state.draft, values: { ...state.draft.values } },
    published: { ...state.published, values: { ...state.published.values } },
    scheduled: state.scheduled,
    dirty: state.dirty,
  });
  const refreshDirty = (): void => {
    state.dirty = JSON.stringify(state.draft.values) !== JSON.stringify(state.published.values);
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

    if (id === 'content.read') return ok(snapshot());
    if (id === 'site.publications') return ok([...pagePublications]);
    if (id === 'site.publish') {
      const note = typeof body.note === 'string' ? body.note : undefined;
      const publication: PagePublication = {
        id: nextPublicationId,
        createdAt: at,
        createdBy: 'owner',
        ...(note === undefined ? {} : { note }),
        contentRevisionId: state.published.revisionId ?? 0,
        blocksRevisionId: nextPublicationId,
      };
      nextPublicationId += 1;
      pagePublications.unshift(publication);
      return ok({ publication });
    }
    if (id === 'site.rollback') {
      const target = pagePublications[0];
      if (target === undefined) return fail(404, 'not_found', 'Публикация не найдена');
      return ok({ publication: target });
    }
    if (id === 'content.history') return ok(state.revisions.map((revision) => ({ ...revision })));
    if (id === 'content.preview') {
      return ok({ token: 'preview-token', expiresAt: '2026-12-23T12:15:00.000Z' });
    }
    if (id === 'content.saveDraft') {
      if (body.expectedVersion !== state.draft.version) {
        return fail(409, 'conflict', 'Черновик уже изменён в другой вкладке — обновите страницу');
      }
      const values = body.values as Record<string, string>;
      state.draft = {
        values: { ...state.draft.values, ...values },
        version: state.draft.version + 1,
        updatedAt: at,
        updatedBy: 'owner',
      };
      refreshDirty();
      return ok(snapshot());
    }
    if (id === 'content.publish') {
      if (body.expectedVersion !== state.draft.version) {
        return fail(409, 'conflict', 'Черновик уже изменён в другой вкладке — обновите страницу');
      }
      const issues = fields
        .filter((field) => field.required && (state.draft.values[field.key] ?? '').trim() === '')
        .map((field) => ({
          path: [field.key],
          message: 'Поле обязательно для публикации',
        }));
      if (issues.length > 0) {
        return fail(400, 'validation_error', 'Проверьте поля', issues);
      }
      const revisionId = nextRevisionId;
      nextRevisionId += 1;
      const comment = typeof body.comment === 'string' ? body.comment : undefined;
      const publishAt = typeof body.publishAt === 'string' ? body.publishAt : undefined;
      if (publishAt !== undefined) {
        for (const revision of state.revisions) revision.isScheduled = false;
        state.revisions.unshift({
          id: revisionId,
          values: { ...state.draft.values },
          createdAt: at,
          createdBy: 'owner',
          ...(comment === undefined ? {} : { comment }),
          isPublished: false,
          isScheduled: true,
        });
        state.scheduled = { revisionId, publishAt, createdBy: 'owner' };
        state.draft = { ...state.draft, version: state.draft.version + 1 };
        state.dirty = false;
        return ok(snapshot());
      }
      for (const revision of state.revisions) revision.isPublished = false;
      for (const revision of state.revisions) revision.isScheduled = false;
      state.revisions.unshift({
        id: revisionId,
        values: { ...state.draft.values },
        createdAt: at,
        createdBy: 'owner',
        ...(comment === undefined ? {} : { comment }),
        isPublished: true,
        isScheduled: false,
      });
      state.scheduled = null;
      state.published = {
        values: { ...state.draft.values },
        revisionId,
        publishedAt: at,
        publishedBy: 'owner',
      };
      state.draft = {
        ...state.draft,
        version: state.draft.version + 1,
        updatedAt: at,
        updatedBy: 'owner',
      };
      refreshDirty();
      return ok(snapshot());
    }
    if (id === 'content.cancelSchedule') {
      state.scheduled = null;
      for (const revision of state.revisions) revision.isScheduled = false;
      return ok(snapshot());
    }
    if (id === 'content.rollback') {
      if (body.expectedVersion !== state.draft.version) {
        return fail(409, 'conflict', 'Черновик уже изменён в другой вкладке — обновите страницу');
      }
      const revisionId = body.revisionId as number;
      const source = state.revisions.find((revision) => revision.id === revisionId);
      if (source === undefined)
        return fail(404, 'not_found', `Ревизия #${String(revisionId)} не найдена`);
      const newId = nextRevisionId;
      nextRevisionId += 1;
      for (const revision of state.revisions) revision.isPublished = false;
      state.revisions.unshift({
        id: newId,
        values: { ...source.values },
        createdAt: at,
        createdBy: 'owner',
        comment: `Откат к ревизии #${String(revisionId)}`,
        sourceRevisionId: revisionId,
        isPublished: true,
        isScheduled: false,
      });
      state.published = {
        values: { ...source.values },
        revisionId: newId,
        publishedAt: at,
        publishedBy: 'owner',
      };
      state.draft = {
        values: { ...source.values },
        version: state.draft.version + 1,
        updatedAt: at,
        updatedBy: 'owner',
      };
      refreshDirty();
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

describe('ContentPanel', () => {
  it('сохраняет черновик, открывает предпросмотр и публикует несохранённые изменения', async () => {
    const backend = createContentBackend();
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
    render(
      <ContentPanel client={backend.client} panel={panel} onSessionExpired={() => undefined} />,
    );

    const lead = await screen.findByLabelText(/Главный текст/);
    expect((lead as HTMLTextAreaElement).value).toBe('Исходный лид');
    fireEvent.change(lead, { target: { value: 'Черновой заголовок' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить черновик' }));
    expect(await screen.findByText('Черновик сохранён')).toBeTruthy();
    expect(screen.getByText(/Версия черновика: 1/)).toBeTruthy();
    expect(backend.state.draft.values.heroLead).toBe('Черновой заголовок');

    fireEvent.click(screen.getByRole('button', { name: 'Предпросмотр' }));
    await waitFor(() => {
      expect(openSpy).toHaveBeenCalledTimes(1);
    });
    expect(openSpy.mock.calls[0]?.[0]).toBe('https://angarika.ru/preview?token=preview-token');
    expect(await screen.findByText('Предпросмотр открыт')).toBeTruthy();

    fireEvent.change(lead, { target: { value: 'Опубликованный заголовок' } });
    fireEvent.click(screen.getByRole('button', { name: 'Опубликовать' }));
    expect(await screen.findByText(/Ревизия #1 теперь на публичном сайте/)).toBeTruthy();
    expect(backend.state.published.values.heroLead).toBe('Опубликованный заголовок');
    expect(backend.state.published.revisionId).toBe(1);
    expect(backend.requests.filter((request) => request.id === 'content.saveDraft')).toHaveLength(
      2,
    );
    expect(backend.requests.filter((request) => request.id === 'content.publish')).toHaveLength(1);
    expect(await screen.findByText('Ревизия #1')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Сравнить' }));
    expect(await screen.findByText('Изменения при откате к ревизии #1')).toBeTruthy();
    expect(screen.getByText('Эта ревизия совпадает с опубликованной версией')).toBeTruthy();
  });

  it('публикует страницу целиком через page-команды', async () => {
    const backend = createContentBackend();
    render(
      <ContentPanel
        client={backend.client}
        panel={{
          ...panel,
          page: {
            publish: 'site.publish',
            list: 'site.publications',
            rollback: 'site.rollback',
          },
        }}
        onSessionExpired={() => undefined}
      />,
    );

    expect(await screen.findByText('Публикация страницы')).toBeTruthy();
    expect(screen.getByText(/Страница ещё не публиковалась целиком/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Опубликовать страницу' }));
    expect(await screen.findByText(/Публикация #1: тексты и секции вышли вместе/)).toBeTruthy();
    expect(backend.requests.filter((request) => request.id === 'site.publish')).toHaveLength(1);
    expect(await screen.findByText('#1')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Откатить' })).toBeTruthy();
  });

  it('в read-only режиме не даёт опубликовать страницу', async () => {
    const backend = createContentBackend();
    render(
      <ContentPanel
        client={backend.client}
        panel={{
          ...panel,
          page: {
            publish: 'site.publish',
            list: 'site.publications',
            rollback: 'site.rollback',
          },
        }}
        onSessionExpired={() => undefined}
        readOnly
      />,
    );

    const publish = await screen.findByRole('button', { name: 'Опубликовать страницу' });
    expect((publish as HTMLButtonElement).disabled).toBe(true);
    expect(backend.requests.some((request) => request.id === 'site.publish')).toBe(false);
  });

  it('показывает ошибку обязательного поля и откатывает старую ревизию через подтверждение', async () => {
    const backend = createContentBackend();
    render(
      <ContentPanel client={backend.client} panel={panel} onSessionExpired={() => undefined} />,
    );
    const lead = await screen.findByLabelText(/Главный текст/);

    fireEvent.change(lead, { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Опубликовать' }));
    expect(await screen.findByText('Поле обязательно для публикации')).toBeTruthy();
    expect(lead.getAttribute('aria-invalid')).toBe('true');
    expect(backend.state.published.revisionId).toBeNull();

    fireEvent.change(lead, { target: { value: 'Версия один' } });
    fireEvent.click(screen.getByRole('button', { name: 'Опубликовать' }));
    expect(await screen.findByText(/Ревизия #1 теперь на публичном сайте/)).toBeTruthy();
    expect(backend.state.published.values.heroLead).toBe('Версия один');

    fireEvent.change(lead, { target: { value: 'Версия два' } });
    fireEvent.click(screen.getByRole('button', { name: 'Опубликовать' }));
    await waitFor(() => {
      expect(backend.state.published.values.heroLead).toBe('Версия два');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Откатить' }));
    expect(await screen.findByText('Откатить к ревизии #1?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить откат' }));
    expect(await screen.findByText('Откат опубликован')).toBeTruthy();
    expect(backend.state.published.values.heroLead).toBe('Версия один');
    expect(backend.state.published.revisionId).toBe(3);
    expect(await screen.findByText('откат из #1')).toBeTruthy();
  });

  it('публикует по расписанию и отменяет его', async () => {
    const backend = createContentBackend();
    render(
      <ContentPanel client={backend.client} panel={panel} onSessionExpired={() => undefined} />,
    );
    const lead = await screen.findByLabelText(/Главный текст/);

    fireEvent.change(lead, { target: { value: 'Запланированный текст' } });
    fireEvent.change(screen.getByLabelText('Опубликовать по расписанию'), {
      target: { value: '2026-12-25T10:00' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Опубликовать' }));

    expect(await screen.findByText(/выйдет на сайте/u)).toBeTruthy();
    expect(backend.state.scheduled).toMatchObject({ revisionId: 1, createdBy: 'owner' });
    expect(backend.state.published.revisionId).toBeNull();
    expect(backend.state.revisions[0]?.isScheduled).toBe(true);
    const publishRequest = backend.requests.find((request) => request.id === 'content.publish');
    expect(publishRequest?.body.publishAt).toBe(new Date('2026-12-25T10:00').toISOString());
    expect(await screen.findByText(/Выйдет/u)).toBeTruthy();
    expect(await screen.findByText('запланирована')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Отменить расписание' }));
    expect(await screen.findByText('Расписание отменено')).toBeTruthy();
    expect(backend.state.scheduled).toBeNull();
    expect(backend.requests.some((request) => request.id === 'content.cancelSchedule')).toBe(true);
  });
});

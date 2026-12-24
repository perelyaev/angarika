// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AdminManifest, AdminSettingField, AdminSystemInfo } from '@angarika/admin';
import { App } from './App.js';
import { AdminClient } from './api.js';

interface FakeValues {
  siteTitle: string;
  announcement: string;
  maintenance: boolean;
}

interface FakeBackend {
  readonly fetch: typeof fetch;
  readonly state: {
    authenticated: boolean;
    readonly csrf: string;
    version: number;
    readonly values: FakeValues;
    updatedAt: string | null;
    updateCalls: number;
  };
}

const fields: readonly AdminSettingField[] = [
  {
    key: 'siteTitle',
    label: 'Название сайта',
    description: 'Отображается в шапке',
    kind: 'text',
    required: true,
    defaultValue: 'Angarika',
  },
  {
    key: 'announcement',
    label: 'Объявление',
    kind: 'textarea',
    required: false,
    defaultValue: '',
  },
  {
    key: 'maintenance',
    label: 'Режим обслуживания',
    kind: 'boolean',
    required: true,
    defaultValue: false,
  },
];

function createBackend(): FakeBackend {
  const state: FakeBackend['state'] = {
    authenticated: false,
    csrf: 'test-csrf',
    version: 0,
    values: { siteTitle: 'Angarika', announcement: '', maintenance: false },
    updatedAt: null,
    updateCalls: 0,
  };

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
  const actor = { id: 'owner', capabilities: ['settings.read', 'settings.write', 'system.read'] };
  const session = () => ({
    authenticated: true as const,
    actor,
    csrfToken: state.csrf,
    expiresAt: '2026-12-24T00:00:00.000Z',
  });
  const manifest: AdminManifest = {
    apiVersion: 1,
    actor,
    navigation: [
      { id: 'settings', title: 'Настройки сайта', kind: 'settings', order: 100 },
      { id: 'system', title: 'О системе', kind: 'system', order: 900 },
    ],
    panels: [
      {
        kind: 'settings',
        id: 'settings',
        title: 'Настройки сайта',
        description: 'Тексты лендинга без деплоя',
        capability: 'settings.read',
        order: 100,
        readCommand: 'settings.read',
        command: 'settings.update',
        fields,
      },
      {
        kind: 'system',
        id: 'system',
        title: 'О системе',
        capability: 'system.read',
        order: 900,
      },
    ],
    commands: [
      {
        id: 'settings.read',
        title: 'Прочитать: Настройки сайта',
        capability: 'settings.read',
        mutates: false,
        danger: false,
      },
      {
        id: 'settings.update',
        title: 'Изменить: Настройки сайта',
        capability: 'settings.write',
        mutates: true,
        danger: false,
      },
    ],
  };
  const system: AdminSystemInfo = {
    apiVersion: 1,
    adminVersion: '0.1.0',
    appName: 'angarika.ru',
    appVersion: '3.1.0',
    buildTime: '2026-12-23T10:00:00.000Z',
    startedAt: '2026-12-23T11:00:00.000Z',
    now: '2026-12-23T12:00:00.000Z',
    uptimeMs: 3_600_000,
    health: 'ok',
  };

  const fetchImpl: typeof fetch = async (input, init) => {
    await Promise.resolve();
    const rawUrl =
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(rawUrl, 'https://admin.example');
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    const body =
      typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};

    if (url.pathname === '/api/session') {
      if (method === 'GET') {
        return ok(state.authenticated ? session() : { authenticated: false });
      }
      if (method === 'POST') {
        if (body.password !== 'secret-password') {
          return fail(401, 'invalid_credentials', 'Неверный пароль');
        }
        state.authenticated = true;
        return ok(session());
      }
      if (method === 'DELETE') {
        if (!state.authenticated) {
          return fail(401, 'unauthenticated', 'Требуется вход в админку');
        }
        if (headers.get('x-csrf-token') !== state.csrf) {
          return fail(403, 'csrf_failed', 'Неверный CSRF-токен');
        }
        state.authenticated = false;
        return ok({ authenticated: false });
      }
    }

    if (!state.authenticated) {
      return fail(401, 'unauthenticated', 'Требуется вход в админку');
    }
    if (url.pathname === '/api/manifest') return ok(manifest);
    if (url.pathname === '/api/system') return ok(system);
    if (url.pathname === '/api/commands/settings.read') {
      return ok({ values: state.values, version: state.version, updatedAt: state.updatedAt });
    }
    if (url.pathname === '/api/commands/settings.update') {
      state.updateCalls += 1;
      if (headers.get('x-csrf-token') !== state.csrf) {
        return fail(403, 'csrf_failed', 'Неверный CSRF-токен');
      }
      if (body.expectedVersion !== state.version) {
        return fail(409, 'conflict', 'Настройки уже изменены в другой вкладке — обновите страницу');
      }
      const incoming = body.values;
      if (typeof incoming !== 'object' || incoming === null || Array.isArray(incoming)) {
        return fail(400, 'validation_error', 'Ожидается объект значений');
      }
      const patch = incoming as Record<string, unknown>;
      const next: FakeValues = { ...state.values };
      const changed: string[] = [];
      if (typeof patch.siteTitle !== 'string' || patch.siteTitle.trim() === '') {
        return fail(400, 'validation_error', 'Проверьте поля', [
          { path: ['values', 'siteTitle'], message: 'Строка не может быть пустой' },
        ]);
      }
      if (typeof patch.announcement !== 'string') {
        return fail(400, 'validation_error', 'Проверьте поля', [
          { path: ['values', 'announcement'], message: 'Ожидается строка' },
        ]);
      }
      if (typeof patch.maintenance !== 'boolean') {
        return fail(400, 'validation_error', 'Проверьте поля', [
          { path: ['values', 'maintenance'], message: 'Ожидается boolean' },
        ]);
      }
      if (patch.siteTitle !== state.values.siteTitle) changed.push('siteTitle');
      if (patch.announcement !== state.values.announcement) changed.push('announcement');
      if (patch.maintenance !== state.values.maintenance) changed.push('maintenance');
      next.siteTitle = patch.siteTitle;
      next.announcement = patch.announcement;
      next.maintenance = patch.maintenance;
      Object.assign(state.values, next);
      state.version += 1;
      state.updatedAt = '2026-12-23T12:00:00.000Z';
      return ok({
        values: { ...state.values },
        version: state.version,
        updatedAt: state.updatedAt,
        changedKeys: changed,
      });
    }
    return fail(404, 'not_found', 'Не найдено');
  };

  return { fetch: fetchImpl, state };
}

function clientFor(backend: FakeBackend): AdminClient {
  return new AdminClient({ fetch: backend.fetch, baseUrl: 'https://admin.example' });
}

async function loginThroughUi(): Promise<void> {
  const password = await screen.findByLabelText('Пароль владельца');
  fireEvent.change(password, { target: { value: 'secret-password' } });
  fireEvent.click(screen.getByRole('button', { name: 'Войти' }));
  await screen.findByLabelText('Название сайта');
}

beforeEach(() => {
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  cleanup();
});

describe('Console App', () => {
  it('входит, меняет настройки с булевым полем, открывает систему и выходит', async () => {
    const backend = createBackend();
    render(<App client={clientFor(backend)} />);

    const password = await screen.findByLabelText('Пароль владельца');
    fireEvent.change(password, { target: { value: 'wrong' } });
    fireEvent.click(screen.getByRole('button', { name: 'Войти' }));
    expect(await screen.findByText('Неверный пароль')).toBeTruthy();

    fireEvent.change(password, { target: { value: 'secret-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Войти' }));
    const titleInput = await screen.findByLabelText('Название сайта');
    expect((titleInput as HTMLInputElement).value).toBe('Angarika');
    expect(screen.getByRole('link', { name: /Настройки сайта/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /О системе/ })).toBeTruthy();

    fireEvent.change(titleInput, { target: { value: 'Новый заголовок' } });
    fireEvent.click(screen.getByLabelText('Режим обслуживания'));
    const save = screen.getByRole('button', { name: 'Сохранить' });
    expect((save as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(save);

    expect(await screen.findByText(/Изменения сохранены: siteTitle, maintenance/)).toBeTruthy();
    expect(backend.state.values.siteTitle).toBe('Новый заголовок');
    expect(backend.state.values.maintenance).toBe(true);
    expect((save as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole('link', { name: /О системе/ }));
    expect(await screen.findByRole('heading', { level: 1, name: 'О системе' })).toBeTruthy();
    expect(await screen.findByText('3.1.0')).toBeTruthy();
    expect(screen.getByText('1 ч', { exact: false })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Выйти' }));
    expect(await screen.findByRole('heading', { name: 'Вход в консоль' })).toBeTruthy();
    expect(backend.state.authenticated).toBe(false);
  });

  it('показывает ошибку поля от сервера и не теряет введённое значение', async () => {
    const backend = createBackend();
    render(<App client={clientFor(backend)} />);
    await loginThroughUi();

    const titleInput = screen.getByLabelText('Название сайта');
    fireEvent.change(titleInput, { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    expect(await screen.findByText('Строка не может быть пустой')).toBeTruthy();
    expect(titleInput.getAttribute('aria-invalid')).toBe('true');
    expect((titleInput as HTMLInputElement).value).toBe('   ');
    expect(backend.state.values.siteTitle).toBe('Angarika');
    expect(backend.state.updateCalls).toBe(1);
  });

  it('предлагает перезагрузить значения при конфликте версий', async () => {
    const backend = createBackend();
    render(<App client={clientFor(backend)} />);
    await loginThroughUi();

    const titleInput = screen.getByLabelText('Название сайта');
    fireEvent.change(titleInput, { target: { value: 'Моя правка' } });
    backend.state.version += 1;
    backend.state.values.siteTitle = 'Другая вкладка';
    backend.state.updatedAt = '2026-12-23T13:00:00.000Z';
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    expect(await screen.findByText('Конфликт версий')).toBeTruthy();
    expect(backend.state.values.siteTitle).toBe('Другая вкладка');
    fireEvent.click(screen.getByRole('button', { name: 'Загрузить актуальные значения' }));
    await screen.findByDisplayValue('Другая вкладка');
    expect(screen.getByLabelText<HTMLInputElement>('Название сайта').value).toBe('Другая вкладка');
    expect(backend.state.updateCalls).toBe(1);
  });
});

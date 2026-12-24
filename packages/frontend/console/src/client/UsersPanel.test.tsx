// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { AdminUserSummary, AdminUsersPanelDescriptor } from '@angarika/admin';
import { AdminClient } from './api.js';
import { UsersPanel } from './UsersPanel.js';

const panel: AdminUsersPanelDescriptor = {
  kind: 'users',
  id: 'users',
  title: 'Пользователи',
  capability: 'users.read',
  order: 700,
  commands: {
    list: 'users.list',
    create: 'users.create',
    setRole: 'users.setRole',
    setDisabled: 'users.setDisabled',
    resetPassword: 'users.resetPassword',
  },
  roles: [
    { value: 'owner', label: 'Владелец' },
    { value: 'editor', label: 'Редактор' },
    { value: 'viewer', label: 'Наблюдатель' },
  ],
  policy: { minLength: 12 },
};

interface MutableUser {
  id: string;
  username: string;
  role: AdminUserSummary['role'];
  disabled: boolean;
  createdAt: string;
  createdBy: string;
  mfaEnabled: boolean;
}

interface Backend {
  readonly client: AdminClient;
  readonly calls: { id: string; body: Record<string, unknown> }[];
  users: MutableUser[];
}

function user(
  id: string,
  username: string,
  role: 'owner' | 'editor' | 'viewer',
  disabled = false,
): MutableUser {
  return {
    id,
    username,
    role,
    disabled,
    createdAt: '2026-12-24T09:00:00.000Z',
    createdBy: 'owner',
    mfaEnabled: false,
  };
}

function createBackend(): Backend {
  const users: MutableUser[] = [
    user('owner-0001', 'owner', 'owner'),
    user('editor-0001', 'editor', 'editor'),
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
    if (id === 'users.list') return ok({ items: users.map((item) => ({ ...item })) });
    if (id === 'users.create') {
      const created = user(
        'created-0001',
        String(body.username),
        body.role as 'owner' | 'editor' | 'viewer',
      );
      users.push(created);
      return ok(created);
    }
    if (id === 'users.setRole') {
      const target = users.find((item) => item.id === body.id);
      if (target !== undefined) target.role = body.role as AdminUserSummary['role'];
      return ok(target);
    }
    if (id === 'users.setDisabled') {
      const target = users.find((item) => item.id === body.id);
      if (target !== undefined) target.disabled = body.disabled === true;
      return ok(target);
    }
    if (id === 'users.resetPassword') return ok({ revoked: 1 });
    return ok({});
  };
  return {
    client: new AdminClient({ fetch: fetchImpl, baseUrl: 'https://admin.example' }),
    calls,
    users,
  };
}

afterEach(() => {
  cleanup();
});

describe('UsersPanel', () => {
  it('показывает пользователей, создаёт нового, меняет роль и отключает', async () => {
    const backend = createBackend();
    render(<UsersPanel client={backend.client} panel={panel} onSessionExpired={() => undefined} />);

    expect(await screen.findByText('editor')).toBeTruthy();
    expect(screen.getByText('owner')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Логин'), { target: { value: 'viewer' } });
    fireEvent.change(screen.getByLabelText('Роль'), { target: { value: 'viewer' } });
    fireEvent.change(screen.getByLabelText('Пароль'), {
      target: { value: 'viewer long password' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Создать пользователя' }));

    expect(await screen.findByText('Пользователь создан')).toBeTruthy();
    const create = backend.calls.find((call) => call.id === 'users.create');
    expect(create?.body).toMatchObject({ username: 'viewer', role: 'viewer' });

    fireEvent.change(screen.getByLabelText('Роль editor'), { target: { value: 'viewer' } });
    await waitFor(() => {
      expect(backend.calls.some((call) => call.id === 'users.setRole')).toBe(true);
    });
    expect(backend.users.find((item) => item.username === 'editor')?.role).toBe('viewer');

    fireEvent.click(screen.getByRole('button', { name: 'Отключить editor' }));
    await waitFor(() => {
      expect(backend.calls.some((call) => call.id === 'users.setDisabled')).toBe(true);
    });
    const disable = backend.calls.find((call) => call.id === 'users.setDisabled');
    expect(disable?.body).toMatchObject({ id: 'editor-0001', disabled: true });

    fireEvent.click(screen.getByRole('button', { name: 'Сбросить пароль owner' }));
    fireEvent.change(screen.getByLabelText('Новый пароль owner'), {
      target: { value: 'brand new password' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить пароль' }));
    await waitFor(() => {
      expect(backend.calls.some((call) => call.id === 'users.resetPassword')).toBe(true);
    });
  });

  it('не отправляет короткий пароль и показывает ошибку', async () => {
    const backend = createBackend();
    render(<UsersPanel client={backend.client} panel={panel} onSessionExpired={() => undefined} />);
    await screen.findByText('editor');
    fireEvent.change(screen.getByLabelText('Логин'), { target: { value: 'newbie' } });
    fireEvent.change(screen.getByLabelText('Пароль'), { target: { value: 'short' } });
    fireEvent.click(screen.getByRole('button', { name: 'Создать пользователя' }));
    expect(await screen.findByText('Проверьте поля')).toBeTruthy();
    expect(backend.calls.some((call) => call.id === 'users.create')).toBe(false);
  });
});

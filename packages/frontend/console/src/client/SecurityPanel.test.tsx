// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AdminSecurityPanelDescriptor, AdminSessionSummary } from '@angarika/admin';
import { AdminClient } from './api.js';
import { SecurityPanel } from './SecurityPanel.js';

const panel: AdminSecurityPanelDescriptor = {
  kind: 'security',
  id: 'security',
  title: 'Безопасность',
  capability: 'security.read',
  order: 800,
  commands: {
    sessions: 'security.sessions',
    changePassword: 'security.changePassword',
    revokeSession: 'security.revokeSession',
    logoutEverywhere: 'security.logoutEverywhere',
    mfaStatus: 'security.mfaStatus',
    mfaStart: 'security.mfaStart',
    mfaConfirm: 'security.mfaConfirm',
    mfaDisable: 'security.mfaDisable',
  },
  policy: { minLength: 12 },
};

interface FakeBackend {
  readonly client: AdminClient;
  readonly calls: string[];
  sessions: AdminSessionSummary[];
  readonly password: { current: string };
  mfa: { enabled: boolean; enabledAt: string | null; pending: boolean };
}

function createBackend(): FakeBackend {
  const calls: string[] = [];
  const sessions: AdminSessionSummary[] = [
    {
      id: 'session-current',
      createdAt: '2026-12-24T08:00:00.000Z',
      expiresAt: '2026-12-24T20:00:00.000Z',
      current: true,
      ip: '127.0.0.1',
      userAgent: 'Mozilla/5.0 Chrome/131',
    },
    {
      id: 'session-other',
      createdAt: '2026-12-23T08:00:00.000Z',
      expiresAt: '2026-12-23T20:00:00.000Z',
      current: false,
      ip: '10.0.0.2',
      userAgent: 'Mozilla/5.0 Firefox/133',
    },
  ];
  const state = { current: 'правильный текущий пароль' };
  const mfa = { enabled: false, enabledAt: null as string | null, pending: false };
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

  const fetchImpl: typeof fetch = async (input, init) => {
    await Promise.resolve();
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const id = decodeURIComponent(url.split('/api/commands/')[1] ?? '');
    const body: Record<string, unknown> =
      typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    calls.push(id);
    if (id === 'security.sessions') return ok({ items: sessions });
    if (id === 'security.mfaStatus') {
      return ok({
        enabled: mfa.enabled,
        enabledAt: mfa.enabledAt,
        recoveryCodesLeft: mfa.enabled ? 10 : 0,
        pending: mfa.pending,
      });
    }
    if (id === 'security.mfaStart') {
      mfa.pending = true;
      return ok({
        secret: 'JBSWY3DPEHPK3PXP',
        otpauthUrl: 'otpauth://totp/Angarika:owner?secret=JBSWY3DPEHPK3PXP',
      });
    }
    if (id === 'security.mfaConfirm') {
      if (body.code !== '123456') {
        return fail(400, 'validation_error', 'Код не подошёл', [
          { path: ['code'], message: 'Проверьте код в приложении' },
        ]);
      }
      mfa.enabled = true;
      mfa.pending = false;
      mfa.enabledAt = '2026-12-24T09:00:00.000Z';
      return ok({
        recoveryCodes: ['AAAAA-BBBBB', 'CCCCC-DDDDD'],
        enabledAt: '2026-12-24T09:00:00.000Z',
      });
    }
    if (id === 'security.mfaDisable') {
      if (body.password !== state.current || body.code !== '123456') {
        return fail(400, 'invalid_input', 'Текущий пароль неверен');
      }
      mfa.enabled = false;
      mfa.pending = false;
      mfa.enabledAt = null;
      return ok({ disabled: true });
    }
    if (id === 'security.changePassword') {
      if (body.currentPassword !== state.current) {
        return fail(400, 'invalid_input', 'Текущий пароль неверен');
      }
      if (typeof body.newPassword !== 'string' || body.newPassword.length < 12) {
        return fail(400, 'validation_error', 'Новый пароль не подходит', [
          { path: ['newPassword'], message: 'Пароль должен быть не короче 12 символов' },
        ]);
      }
      state.current = body.newPassword;
      sessions.splice(1, sessions.length - 1);
      return ok({ sessionsRevoked: 1, updatedAt: '2026-12-24T09:00:00.000Z' });
    }
    if (id === 'security.revokeSession') {
      const index = sessions.findIndex((session) => session.id === body.id);
      if (index < 0) return fail(404, 'not_found', 'Сессия не найдена');
      const [removed] = sessions.splice(index, 1);
      return ok({ removed: removed === undefined ? 0 : 1 });
    }
    if (id === 'security.logoutEverywhere') {
      const removed = sessions.length;
      sessions.splice(0, sessions.length);
      return ok({ removed });
    }
    return fail(404, 'not_found', 'нет команды');
  };

  return {
    client: new AdminClient({ fetch: fetchImpl, baseUrl: 'https://admin.example' }),
    calls,
    sessions,
    password: state,
    mfa,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('SecurityPanel', () => {
  it('показывает сессии, проверяет форму и меняет пароль', async () => {
    const backend = createBackend();
    render(
      <SecurityPanel client={backend.client} panel={panel} onSessionExpired={() => undefined} />,
    );

    expect(await screen.findByText('Chrome')).toBeTruthy();
    expect(screen.getByText('Firefox')).toBeTruthy();
    expect(screen.getByText('текущая')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Текущий пароль'), {
      target: { value: 'правильный текущий пароль' },
    });
    fireEvent.change(screen.getByLabelText('Новый пароль'), {
      target: { value: 'короткий' },
    });
    fireEvent.change(screen.getByLabelText('Повторите новый пароль'), {
      target: { value: 'короткий' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Сменить пароль' }));
    expect(await screen.findByText('Пароль должен быть не короче 12 символов')).toBeTruthy();
    expect(backend.calls.filter((call) => call === 'security.changePassword')).toHaveLength(0);

    fireEvent.change(screen.getByLabelText('Новый пароль'), {
      target: { value: 'новая длинная фраза входа' },
    });
    fireEvent.change(screen.getByLabelText('Повторите новый пароль'), {
      target: { value: 'новая длинная фраза входа' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Сменить пароль' }));
    expect(await screen.findByText('Пароль изменён')).toBeTruthy();
    expect(backend.password.current).toBe('новая длинная фраза входа');
    await waitFor(() => {
      expect(screen.queryByText('Firefox')).toBeNull();
    });
    expect(backend.calls).toContain('security.sessions');
  });

  it('сообщает о несовпадении паролей, отзывает сессию и выходит везде', async () => {
    const backend = createBackend();
    const onSessionExpired = vi.fn();
    render(
      <SecurityPanel client={backend.client} panel={panel} onSessionExpired={onSessionExpired} />,
    );

    await screen.findByText('Firefox');
    fireEvent.change(screen.getByLabelText('Текущий пароль'), {
      target: { value: 'правильный текущий пароль' },
    });
    fireEvent.change(screen.getByLabelText('Новый пароль'), {
      target: { value: 'первая длинная фраза' },
    });
    fireEvent.change(screen.getByLabelText('Повторите новый пароль'), {
      target: { value: 'вторая длинная фраза' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Сменить пароль' }));
    expect(await screen.findByText('Пароли не совпадают')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Завершить' }));
    expect(await screen.findByText('Сессия завершена')).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByText('Firefox')).toBeNull();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Выйти на всех устройствах' }));
    await waitFor(() => {
      expect(onSessionExpired).toHaveBeenCalledTimes(1);
    });
    expect(backend.calls).toEqual(
      expect.arrayContaining([
        'security.sessions',
        'security.revokeSession',
        'security.logoutEverywhere',
      ]),
    );
  });

  it('включает 2FA с подтверждением кода, показывает резервные коды и выключает по паролю', async () => {
    const backend = createBackend();
    render(
      <SecurityPanel client={backend.client} panel={panel} onSessionExpired={() => undefined} />,
    );

    expect(await screen.findByText('Выключен')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Включить 2FA' }));
    expect(await screen.findByText('JBSWY3DPEHPK3PXP')).toBeTruthy();
    expect(screen.getByText(/otpauth:\/\/totp/u)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Код из приложения'), {
      target: { value: '000000' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить и включить' }));
    expect(await screen.findByText('Код не подошёл')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Код из приложения'), {
      target: { value: '123456' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить и включить' }));
    expect(await screen.findByText('Сохраните резервные коды')).toBeTruthy();
    expect(screen.getByText(/AAAAA-BBBBB/u)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Сохранил' }));
    expect(await screen.findByText('Включён')).toBeTruthy();
    expect(backend.mfa.enabled).toBe(true);

    fireEvent.change(screen.getByLabelText('Пароль для подтверждения'), {
      target: { value: 'правильный текущий пароль' },
    });
    fireEvent.change(screen.getByLabelText('Код из приложения или резервный'), {
      target: { value: '123456' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Выключить 2FA' }));
    expect(await screen.findByText('Двухфакторный вход выключен')).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByText('Выключен')).toBeTruthy();
    });
    expect(backend.mfa.enabled).toBe(false);
  });
});

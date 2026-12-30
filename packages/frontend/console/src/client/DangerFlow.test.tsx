// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AdminAuthenticatedSession,
  AdminManifest,
  AdminResourcePanelDescriptor,
} from '@angarika/admin';
import { AdminClient } from './api.js';
import { ConsoleShell } from './ConsoleShell.js';

const actor = { id: 'owner', capabilities: ['audit.read', 'audit.write'] };
const session: AdminAuthenticatedSession = {
  authenticated: true,
  actor,
  csrfToken: 'csrf',
  expiresAt: '2026-12-24T20:00:00.000Z',
};

const panel: AdminResourcePanelDescriptor = {
  kind: 'resource',
  id: 'audit',
  title: 'Журнал действий',
  capability: 'audit.read',
  order: 500,
  resource: 'audit',
  fields: [{ name: 'commandId', label: 'Команда', type: 'code' }],
  filters: [],
  exportCommand: 'audit.export',
  pruneCommand: 'audit.prune',
};

const manifest: AdminManifest = {
  apiVersion: 1,
  actor,
  navigation: [{ id: 'audit', title: 'Журнал действий', kind: 'resource', order: 500 }],
  panels: [panel],
  commands: [
    {
      id: 'audit.export',
      title: 'Выгрузить журнал аудита',
      mutates: false,
      danger: false,
    },
    {
      id: 'audit.prune',
      title: 'Очистить старые записи аудита',
      description: 'Удаляет записи старше N дней',
      mutates: true,
      danger: true,
    },
  ],
};

interface Backend {
  readonly client: AdminClient;
  readonly calls: string[];
  readonly downloaded: string[];
}

function createBackend(): Backend {
  const calls: string[] = [];
  const downloaded: string[] = [];
  const ok = (data: unknown): Response =>
    new Response(JSON.stringify({ ok: true, apiVersion: 1, data }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  const fetchImpl: typeof fetch = async (input, init) => {
    await Promise.resolve();
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('/api/resources/audit/list')) {
      return ok({ items: [{ commandId: 'content.publish' }] });
    }
    const id = decodeURIComponent(url.split('/api/commands/')[1] ?? '');
    calls.push(id);
    const body: Record<string, unknown> =
      typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    if (id === 'audit.prune') return ok({ removed: Number(body.olderThanDays ?? 0) });
    if (id === 'audit.export') {
      downloaded.push(JSON.stringify(body));
      return ok({ items: [{ commandId: 'content.publish' }] });
    }
    return ok({});
  };
  return {
    client: new AdminClient({ fetch: fetchImpl, baseUrl: 'https://admin.example' }),
    calls,
    downloaded,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('подтверждение опасных команд', () => {
  it('спрашивает подтверждение из манифеста и отменяет вызов', async () => {
    const backend = createBackend();
    render(
      <ConsoleShell
        client={backend.client}
        session={session}
        manifest={manifest}
        selectedPanel={panel}
        onLogout={() => Promise.resolve()}
        onSessionExpired={() => undefined}
      />,
    );

    await screen.findByText('content.publish');
    fireEvent.click(screen.getByRole('button', { name: 'Удалить старые' }));

    expect(await screen.findByRole('alertdialog')).toBeTruthy();
    expect(screen.getByText('Удаляет записи старше N дней')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));

    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(backend.calls).not.toContain('audit.prune');
  });

  it('выполняет команду после подтверждения и выгружает JSON без подтверждения', async () => {
    const backend = createBackend();
    const createObjectUrl = vi.fn(() => 'blob:audit');
    const revokeObjectUrl = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectUrl, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectUrl, configurable: true });
    const clicked: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(
      this: HTMLAnchorElement,
    ): void {
      clicked.push(this.download);
    });

    render(
      <ConsoleShell
        client={backend.client}
        session={session}
        manifest={manifest}
        selectedPanel={panel}
        onLogout={() => Promise.resolve()}
        onSessionExpired={() => undefined}
      />,
    );

    await screen.findByText('content.publish');
    fireEvent.click(screen.getByRole('button', { name: 'Скачать JSON' }));
    await waitFor(() => {
      expect(clicked).toHaveLength(1);
    });
    expect(createObjectUrl).toHaveBeenCalledTimes(1);
    expect(clicked[0]).toMatch(/^audit-\d{4}-\d{2}-\d{2}\.json$/u);
    expect(backend.calls).not.toContain('audit.prune');

    fireEvent.click(screen.getByRole('button', { name: 'Удалить старые' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Подтвердить' }));
    await waitFor(() => {
      expect(backend.calls).toContain('audit.prune');
    });
    expect(await screen.findByText('Удалено записей: 90')).toBeTruthy();
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:audit');
  });
});

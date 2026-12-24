// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { AdminResourcePanelDescriptor } from '@angarika/admin';
import { ResourcePanel } from './ResourcePanel.js';
import { AdminClient } from './api.js';

interface Query {
  cursor?: string;
  limit?: number;
  filters?: Record<string, string>;
}

interface Row {
  readonly id: number;
  readonly at: string;
  readonly actorId: string;
  readonly commandId: string;
  readonly result: 'ok' | 'error';
  readonly errorCode?: string;
  readonly requestId: string;
  readonly details?: Record<string, unknown>;
}

const rows: readonly Row[] = [
  {
    id: 4,
    at: '2026-12-23T12:04:00.000Z',
    actorId: 'owner',
    commandId: 'settings.update',
    result: 'ok',
    requestId: 'req-4',
    details: { version: 2, changedKeys: ['siteTitle'] },
  },
  {
    id: 3,
    at: '2026-12-23T12:03:00.000Z',
    actorId: 'owner',
    commandId: 'settings.update',
    result: 'ok',
    requestId: 'req-3',
  },
  {
    id: 2,
    at: '2026-12-23T12:02:00.000Z',
    actorId: 'owner',
    commandId: 'settings.update',
    result: 'error',
    errorCode: 'csrf_failed',
    requestId: 'req-2',
  },
  {
    id: 1,
    at: '2026-12-23T12:01:00.000Z',
    actorId: 'owner',
    commandId: 'settings.read',
    result: 'ok',
    requestId: 'req-1',
  },
];

const panel: AdminResourcePanelDescriptor = {
  kind: 'resource',
  id: 'audit',
  title: 'Журнал действий',
  description: 'Операции Admin API',
  capability: 'audit.read',
  order: 500,
  resource: 'audit',
  fields: [
    { name: 'at', label: 'Время', type: 'datetime' },
    { name: 'actorId', label: 'Актор', type: 'code' },
    { name: 'commandId', label: 'Команда', type: 'code' },
    {
      name: 'result',
      label: 'Результат',
      type: 'badge',
      valueLabels: { ok: 'успех', error: 'ошибка' },
      tones: { ok: 'success', error: 'danger' },
    },
    { name: 'errorCode', label: 'Ошибка', type: 'code' },
    { name: 'requestId', label: 'Request ID', type: 'code' },
    { name: 'details', label: 'Детали', type: 'json' },
  ],
  filters: [
    {
      name: 'result',
      label: 'Результат',
      type: 'select',
      options: [
        { value: 'ok', label: 'успех' },
        { value: 'error', label: 'ошибка' },
      ],
    },
    { name: 'commandId', label: 'Команда', type: 'text' },
  ],
};

function createResourceClient(): {
  readonly client: AdminClient;
  readonly requests: Query[];
} {
  const requests: Query[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    await Promise.resolve();
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.endsWith('/api/resources/audit/list')) {
      return new Response(
        JSON.stringify({ ok: false, apiVersion: 1, error: { code: 'not_found' } }),
        {
          status: 404,
          headers: { 'content-type': 'application/json' },
        },
      );
    }
    const rawBody = typeof init?.body === 'string' ? init.body : '{}';
    const query = JSON.parse(rawBody) as Query;
    requests.push(query);
    const result = query.filters?.result;
    const commandId = query.filters?.commandId;
    const filtered = rows.filter(
      (row) =>
        (result === undefined || row.result === result) &&
        (commandId === undefined || row.commandId === commandId),
    );
    const start = query.cursor === undefined ? 0 : Number(query.cursor);
    const items = filtered.slice(start, start + 2);
    const next = start + 2 < filtered.length ? String(start + 2) : undefined;
    return new Response(
      JSON.stringify({
        ok: true,
        apiVersion: 1,
        data: { items, ...(next === undefined ? {} : { nextCursor: next }) },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  return {
    client: new AdminClient({ fetch: fetchImpl, baseUrl: 'https://admin.example' }),
    requests,
  };
}

afterEach(() => {
  cleanup();
});

describe('ResourcePanel', () => {
  it('рисует колонки и badge, листает курсор и применяет серверные фильтры', async () => {
    const { client, requests } = createResourceClient();
    render(<ResourcePanel client={client} panel={panel} onSessionExpired={() => undefined} />);

    expect(await screen.findByText('req-4')).toBeTruthy();
    expect(screen.getByText('req-3')).toBeTruthy();
    expect(screen.queryByText('req-2')).toBeNull();
    expect(screen.getAllByText('успех').length).toBeGreaterThan(0);
    expect(screen.getByText('Время')).toBeTruthy();
    expect(screen.getByText('Request ID')).toBeTruthy();
    expect(requests[0]).toMatchObject({ limit: 25 });
    expect(requests[0]?.cursor).toBeUndefined();
    expect(requests[0]?.filters).toBeUndefined();

    fireEvent.click(screen.getByRole('button', { name: 'Вперёд' }));
    expect(await screen.findByText('req-2')).toBeTruthy();
    expect(screen.getByText('req-1')).toBeTruthy();
    expect(requests.at(-1)).toMatchObject({ limit: 25, cursor: '2' });
    expect(screen.getByText('csrf_failed')).toBeTruthy();
    expect(screen.getAllByText('ошибка').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'Назад' }));
    expect(await screen.findByText('req-4')).toBeTruthy();
    expect(requests.at(-1)?.cursor).toBeUndefined();

    fireEvent.change(screen.getByLabelText('Результат'), { target: { value: 'error' } });
    fireEvent.click(screen.getByRole('button', { name: 'Применить' }));
    expect(await screen.findByText('req-2')).toBeTruthy();
    expect(screen.queryByText('req-4')).toBeNull();
    expect(requests.at(-1)).toMatchObject({
      limit: 25,
      filters: { result: 'error' },
    });
    expect(requests.at(-1)?.cursor).toBeUndefined();

    fireEvent.click(screen.getByRole('button', { name: 'Сбросить' }));
    expect(await screen.findByText('req-4')).toBeTruthy();
    expect(requests.at(-1)?.filters).toBeUndefined();
  });
});

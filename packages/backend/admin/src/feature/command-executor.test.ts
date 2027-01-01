import type { Context } from '@angarika/core';
import { MemoryIdempotencyStore, MemoryOutbox } from '@angarika/db';
import { describe, expect, it, vi } from 'vitest';
import { AdminCommandExecutor, type CommandExecutorDeps } from './command-executor.js';
import type { AdminCommandDefinition } from '../index.js';

function context(headers: Record<string, string>, body: unknown): Context {
  return {
    requestId: 'req-1',
    params: {},
    ip: '127.0.0.1',
    header: (name: string) => headers[name.toLowerCase()] ?? null,
    parseBody: () => Promise.resolve(body),
  } as unknown as Context;
}

function deps(overrides: Partial<CommandExecutorDeps> = {}): CommandExecutorDeps {
  return {
    now: () => new Date(1_000),
    isAllowedOrigin: () => true,
    lookupSession: () => ({
      kind: 'valid',
      actorId: 'owner',
      sessionId: 's1',
      csrfToken: 'csrf',
      expiresAt: '2099-01-01T00:00:00.000Z',
      tokenHash: 'hash',
    }),
    unauthorized: () => new Response(null, { status: 401 }),
    actorFor: () => ({ id: 'owner', username: 'owner', role: 'owner', capabilities: ['*'] }),
    can: () => true,
    csrfMatches: () => true,
    reportError: () => undefined,
    audit: () => undefined,
    internalError: () =>
      new Response(JSON.stringify({ ok: false, code: 'internal_error' }), { status: 500 }),
    success: (_ctx, data) =>
      new Response(JSON.stringify({ ok: true, data }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    error: (_ctx, code) =>
      new Response(JSON.stringify({ ok: false, code }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      }),
    ...overrides,
  };
}

const COMMAND: AdminCommandDefinition<unknown> = {
  id: 'demo.save',
  title: 'Demo save',
  capability: 'content.write',
  mutates: true,
  run: (input: unknown) => Promise.resolve({ saved: input }),
};

describe('AdminCommandExecutor: idempotency и outbox', () => {
  it('повтор с тем же ключом возвращает сохранённый ответ и не запускает команду', async () => {
    const idempotency = new MemoryIdempotencyStore();
    const executor = new AdminCommandExecutor(deps({ idempotency }));
    const run = vi.fn(() => Promise.resolve({ saved: true }));
    const command = { ...COMMAND, run };

    const first = await executor.execute(
      context({ 'idempotency-key': 'k1' }, { title: 'a' }),
      command,
    );
    const second = await executor.execute(
      context({ 'idempotency-key': 'k1' }, { title: 'a' }),
      command,
    );

    expect(await first.json()).toEqual(await second.json());
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('успешная команда пишет событие в outbox', async () => {
    const outbox = new MemoryOutbox({ now: () => 1_000 });
    const executor = new AdminCommandExecutor(deps({ outbox }));

    await executor.execute(context({}, { title: 'a' }), COMMAND);
    const [message] = await outbox.claim(10, 1_000);
    expect(message?.topic).toBe('admin.command');
    expect(message?.payload).toMatchObject({ commandId: 'demo.save', actorId: 'owner' });
  });

  it('конфликт Idempotency-Key не запускает команду', async () => {
    const idempotency = new MemoryIdempotencyStore();
    const executor = new AdminCommandExecutor(deps({ idempotency }));
    await executor.execute(context({ 'idempotency-key': 'k2' }, { title: 'a' }), COMMAND);

    const run = vi.fn();
    const response = await executor.execute(context({ 'idempotency-key': 'k2' }, { title: 'b' }), {
      ...COMMAND,
      run,
    });
    expect(response.status).toBe(400);
    expect(run).not.toHaveBeenCalled();
  });

  it('принимает async-зависимости и дожидается их результата', async () => {
    const calls: string[] = [];
    const executor = new AdminCommandExecutor(
      deps({
        isAllowedOrigin: () => Promise.resolve(true),
        lookupSession: () =>
          Promise.resolve({
            kind: 'valid',
            actorId: 'owner',
            sessionId: 's1',
            csrfToken: 'csrf',
            expiresAt: '2099-01-01T00:00:00.000Z',
            tokenHash: 'hash',
          }),
        actorFor: () => Promise.resolve({ id: 'owner', capabilities: ['*'] }),
        can: () => {
          calls.push('can');
          return Promise.resolve(true);
        },
        csrfMatches: () => {
          calls.push('csrf');
          return Promise.resolve(true);
        },
        audit: () => {
          calls.push('audit');
          return Promise.resolve();
        },
        success: (_ctx, data) => {
          calls.push('success');
          return Promise.resolve(
            new Response(JSON.stringify({ ok: true, data }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
          );
        },
        error: () => Promise.resolve(new Response(null, { status: 400 })),
        reportError: () => Promise.resolve(),
      }),
    );

    const response = await executor.execute(context({}, { title: 'a' }), {
      ...COMMAND,
      run: () => Promise.resolve({ saved: 'async' }),
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      data: { saved: 'async' },
    });
    // Аудит и успешный ответ ждутся до возврата из execute.
    expect(calls).toEqual(['can', 'csrf', 'audit', 'success']);
  });
});

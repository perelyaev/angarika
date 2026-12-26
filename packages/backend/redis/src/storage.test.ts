import { afterAll, describe, expect, it } from 'vitest';
import Redis from 'ioredis-mock';
import { describeStorageContract } from '@angarika/testing';
import type { RedisEvalClient } from './client.js';
import { STORAGE_SCRIPTS, RedisStorage, createRedisStorage } from './storage.js';

const redis = new Redis();
const commandByScript = new Map<string, string>();

for (const [name, script] of Object.entries(STORAGE_SCRIPTS)) {
  const command = `angarika_storage_${name}`;
  redis.defineCommand(command, { numberOfKeys: script.numberOfKeys, lua: script.lua });
  commandByScript.set(script.lua, command);
}

const client = {
  status: 'ready',
  eval: (_script: string, ...args: unknown[]) => {
    const command = commandByScript.get(_script);
    if (command === undefined) throw new Error('RedisStorage: неизвестный скрипт');
    const numberOfKeys = Number(args[0]);
    const keys = args.slice(1, 1 + numberOfKeys).map(String);
    const values = args.slice(1 + numberOfKeys).map(String);
    const methods = redis as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    const method = methods[command];
    if (method === undefined) throw new Error(`RedisStorage: нет команды ${command}`);
    return method.call(redis, ...keys, ...values);
  },
} as RedisEvalClient;

const nodeClient = {
  isOpen: true,
  eval: (_script: string, options: unknown) => {
    const parsed = options as { keys: string[]; arguments: string[] };
    const command = commandByScript.get(_script);
    if (command === undefined) throw new Error('RedisStorage: неизвестный скрипт');
    const methods = redis as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    const method = methods[command];
    if (method === undefined) throw new Error(`RedisStorage: нет команды ${command}`);
    return method.call(redis, ...parsed.keys, ...parsed.arguments);
  },
} as RedisEvalClient;

let prefixSequence = 0;
function uniquePrefix(): string {
  prefixSequence += 1;
  return `test-${String(prefixSequence)}:`;
}

afterAll(() => {
  redis.disconnect();
});

describeStorageContract('RedisStorage', {
  create: () => new RedisStorage(client, { prefix: uniquePrefix() }),
});

describe('RedisStorage: детали', () => {
  it('префикс изолирует хранилища', async () => {
    const a = createRedisStorage(client, { prefix: `${uniquePrefix()}a:` });
    const b = createRedisStorage(client, { prefix: `${uniquePrefix()}b:` });
    await a.set('key', 1);
    await expect(b.get('key')).resolves.toBeUndefined();
    await expect(a.keys()).resolves.toEqual(['key']);
  });

  it('keys/clear экранируют glob-символы в префиксе', async () => {
    const storage = createRedisStorage(client, { prefix: uniquePrefix() });
    await storage.set('a*b', 1);
    await storage.set('a?b', 2);
    await storage.set('a]b', 3);
    await storage.set('a\\b', 4);
    await storage.set('axb', 3);

    await expect(storage.keys('a*')).resolves.toEqual(['a*b']);
    await expect(storage.keys('a?')).resolves.toEqual(['a?b']);
    await expect(storage.keys('a]')).resolves.toEqual(['a]b']);
    await expect(storage.keys('a\\')).resolves.toEqual(['a\\b']);
    await storage.clear('a*');
    await expect(storage.keys()).resolves.toEqual(['a?b', 'a\\b', 'a]b', 'axb']);
  });

  it('настроенный prefix с glob-символами не выходит за namespace', async () => {
    const base = uniquePrefix();
    const wild = createRedisStorage(client, { prefix: `${base}p*:` });
    const other = createRedisStorage(client, { prefix: `${base}pX:` });
    await other.set('victim', 1);

    await expect(wild.keys()).resolves.toEqual([]);
    await wild.clear();
    await expect(other.get('victim')).resolves.toBe(1);

    const bracket = createRedisStorage(client, { prefix: `${base}q[1]:` });
    const sibling = createRedisStorage(client, { prefix: `${base}q1:` });
    await sibling.set('victim', 2);
    await expect(bracket.keys()).resolves.toEqual([]);
    await bracket.clear();
    await expect(sibling.get('victim')).resolves.toBe(2);
  });

  it('слишком большой TTL отклоняется синхронно', () => {
    const storage = createRedisStorage(client, { prefix: uniquePrefix() });
    expect(() => storage.set('x', 1, { ttlMs: 1e19 })).toThrow(RangeError);
    expect(() => storage.set('x', 1, { ttlMs: Number.MAX_VALUE })).toThrow(RangeError);
  });

  it('принимает node-redis-форму eval и пробрасывает ошибки', async () => {
    const storage = createRedisStorage(nodeClient, { prefix: uniquePrefix() });
    await storage.set('node', { ok: true });
    await expect(storage.get('node')).resolves.toEqual({ ok: true });

    const broken = { eval: () => Promise.reject(new Error('redis down')) };
    const failing = createRedisStorage(broken);
    await expect(failing.get('x')).rejects.toThrow('redis down');
  });

  it('без TTL значение живёт и после паузы', async () => {
    const storage = createRedisStorage(client, { prefix: uniquePrefix() });
    await storage.set('persistent', { ok: true });
    await new Promise((resolve) => setTimeout(resolve, 30));
    await expect(storage.get('persistent')).resolves.toEqual({ ok: true });
  });

  it('невалидный клиент отклоняется', () => {
    expect(() => new RedisStorage({} as never)).toThrow(TypeError);
  });
});

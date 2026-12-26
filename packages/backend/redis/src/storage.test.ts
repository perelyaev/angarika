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
    await storage.set('axb', 3);

    await expect(storage.keys('a*')).resolves.toEqual(['a*b']);
    await expect(storage.keys('a?')).resolves.toEqual(['a?b']);
    await storage.clear('a*');
    await expect(storage.keys()).resolves.toEqual(['a?b', 'axb']);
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

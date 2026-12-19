import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeStorageContract } from '@angarika/testing';
import { createStorage as createSqliteStorage, SqliteStorage } from './storage.js';

let directory: string;
const paths = new Set<string>();

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'angarika-sqlite-'));
});

afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

function create(path = join(directory, `${randomUUID()}.db`)): SqliteStorage {
  paths.add(path);
  return createSqliteStorage({ path });
}

describeStorageContract('SqliteStorage', {
  create: () => create(),
  cleanup: (storage) => {
    if (storage instanceof SqliteStorage) storage.close();
  },
});

describe('SqliteStorage: файл и JSON', () => {
  it('данные переживают закрытие и повторное открытие', async () => {
    const path = join(directory, 'persistent.db');
    const first = create(path);

    await first.set('key', { value: 42 });
    first.close();

    const second = create(path);
    await expect(second.get('key')).resolves.toEqual({ value: 42 });
    second.close();
  });

  it('данные переживают другой процесс', async () => {
    const path = join(directory, 'cross-process.db');
    const moduleUrl = pathToFileURL(join(import.meta.dirname, 'storage.ts')).href;
    const script = `
      import { SqliteStorage } from ${JSON.stringify(moduleUrl)};
      const storage = new SqliteStorage({ path: ${JSON.stringify(path)} });
      await storage.set('from-child', { ok: true });
      storage.close();
    `;

    execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
      cwd: import.meta.dirname,
      stdio: 'pipe',
    });

    const storage = create(path);

    try {
      await expect(storage.get('from-child')).resolves.toEqual({ ok: true });
    } finally {
      storage.close();
    }
  });

  it('keys: префикс с % и _ не LIKE-шаблон', async () => {
    const storage = create();

    await storage.set('a%1', 1);
    await storage.set('a%2', 2);
    await storage.set('a_1', 3);
    await storage.set('ab', 4);

    await expect(storage.keys('a%')).resolves.toEqual(['a%1', 'a%2']);
    await expect(storage.keys('a_')).resolves.toEqual(['a_1']);
    storage.close();
  });

  it('JSON-семантика: Date -> строка, Map -> {}', async () => {
    const storage = create();
    const date = new Date('2026-01-02T03:04:05.000Z');

    await storage.set('date', date);
    await storage.set('map', new Map([['a', 1]]));

    await expect(storage.get('date')).resolves.toBe(date.toISOString());
    await expect(storage.get('map')).resolves.toEqual({});
    storage.close();
  });

  it('sweep удаляет просроченные ключи без чтений', async () => {
    const storage = create();

    await storage.set('a', 1, { ttlMs: 10 });
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(storage.size).toBe(1);
    expect(storage.sweep()).toBe(1);
    expect(storage.size).toBe(0);
    storage.close();
  });

  it('невалидный sweepEvery — RangeError', () => {
    expect(() => createSqliteStorage({ sweepEvery: 0 })).toThrow(RangeError);
    expect(() => createSqliteStorage({ sweepEvery: 1.5 })).toThrow(RangeError);
  });
});

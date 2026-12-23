import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/** Структурная копия порта: сьют не тянет ядро в зависимости. */
interface StorageSetOptions {
  readonly ttlMs?: number;
}

interface StoragePort {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown, options?: StorageSetOptions): Promise<void>;
  delete(key: string): Promise<boolean>;
  has(key: string): Promise<boolean>;
  keys(prefix?: string): Promise<readonly string[]>;
  clear(prefix?: string): Promise<void>;
}

export interface StorageContractOptions {
  create: () => StoragePort | Promise<StoragePort>;
  cleanup?: (storage: StoragePort) => void | Promise<void>;
}

/**
 * Один контракт для всех адаптеров: memory и SQLite не должны расходиться
 * в TTL, keys/clear и JSON-семантике. Вызывается из тестов адаптера.
 */
export function describeStorageContract(title: string, options: StorageContractOptions): void {
  describe(`${title}: StoragePort contract`, () => {
    let storage: StoragePort;

    beforeEach(async () => {
      storage = await options.create();
    });

    afterEach(async () => {
      await storage.clear();
      await options.cleanup?.(storage);
    });

    it('get/set/has/delete и повторный delete', async () => {
      await storage.set('user:1', { name: 'Алиса' });

      await expect(storage.get('user:1')).resolves.toEqual({ name: 'Алиса' });
      await expect(storage.has('user:1')).resolves.toBe(true);
      await expect(storage.delete('user:1')).resolves.toBe(true);
      await expect(storage.get('user:1')).resolves.toBeUndefined();
      await expect(storage.delete('user:1')).resolves.toBe(false);
    });

    it('keys: префикс, сортировка, пустой результат', async () => {
      await storage.set('room:2', 'b');
      await storage.set('room:1', 'a');
      await storage.set('user:1', 'u');

      await expect(storage.keys('room:')).resolves.toEqual(['room:1', 'room:2']);
      await expect(storage.keys()).resolves.toEqual(['room:1', 'room:2', 'user:1']);
      await expect(storage.keys('nope:')).resolves.toEqual([]);
    });

    it('clear с префиксом не трогает остальное', async () => {
      await storage.set('a:1', 1);
      await storage.set('a:2', 2);
      await storage.set('b:1', 3);

      await storage.clear('a:');

      await expect(storage.keys()).resolves.toEqual(['b:1']);
    });

    it('keys/clear: символы вне BMP сразу после префикса', async () => {
      const keys = ['user:1', 'user:日本', 'user:😀', 'user:𠀀'];
      for (const key of keys) await storage.set(key, key);
      await storage.set('other:1', 1);

      await expect(storage.keys('user:')).resolves.toEqual(keys);
      await expect(storage.keys('user:😀')).resolves.toEqual(['user:😀']);

      await storage.clear('user:');

      await expect(storage.keys()).resolves.toEqual(['other:1']);
    });

    it('TTL: просроченная запись не видна get/has/keys', async () => {
      await storage.set('session', 'token', { ttlMs: 30 });

      await new Promise((resolve) => setTimeout(resolve, 70));

      await expect(storage.get('session')).resolves.toBeUndefined();
      await expect(storage.has('session')).resolves.toBe(false);
      await expect(storage.keys()).resolves.toEqual([]);
    });

    it('TTL: живая запись видна до срока', async () => {
      await storage.set('session', 'token', { ttlMs: 500 });

      await expect(storage.get('session')).resolves.toBe('token');
      await storage.delete('session');
    });

    it('невалидный TTL — RangeError', () => {
      expect(() => storage.set('x', 1, { ttlMs: 0 })).toThrow(RangeError);
      expect(() => storage.set('x', 1, { ttlMs: -1 })).toThrow(RangeError);
      expect(() => storage.set('x', 1, { ttlMs: Number.NaN })).toThrow(RangeError);
    });

    it('значение проходит JSON round-trip', async () => {
      const value = { name: 'Алиса', tags: ['a', 'b'], nested: { ok: true } };

      await storage.set('json', value);

      await expect(storage.get('json')).resolves.toEqual(value);
    });
  });
}

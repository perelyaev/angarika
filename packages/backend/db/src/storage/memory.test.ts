import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMemoryStorage, MemoryStorage } from './memory.js';

afterEach(() => {
  vi.useRealTimers();
});

describe('MemoryStorage', () => {
  it('get/set/has/delete', async () => {
    const storage = createMemoryStorage();

    await storage.set('user:1', { name: 'Алиса' });

    await expect(storage.get('user:1')).resolves.toEqual({ name: 'Алиса' });
    await expect(storage.has('user:1')).resolves.toBe(true);
    await expect(storage.delete('user:1')).resolves.toBe(true);
    await expect(storage.get('user:1')).resolves.toBeUndefined();
    await expect(storage.delete('user:1')).resolves.toBe(false);
  });

  it('keys фильтрует по префиксу и сортирует', async () => {
    const storage = new MemoryStorage();

    await storage.set('room:2', 'b');
    await storage.set('room:1', 'a');
    await storage.set('user:1', 'u');

    await expect(storage.keys('room:')).resolves.toEqual(['room:1', 'room:2']);
    await expect(storage.keys()).resolves.toEqual(['room:1', 'room:2', 'user:1']);
  });

  it('clear с префиксом не трогает остальное', async () => {
    const storage = createMemoryStorage();

    await storage.set('a:1', 1);
    await storage.set('a:2', 2);
    await storage.set('b:1', 3);

    await storage.clear('a:');

    await expect(storage.keys()).resolves.toEqual(['b:1']);
  });

  it('TTL: запись исчезает после срока', async () => {
    vi.useFakeTimers();
    const storage = createMemoryStorage();

    await storage.set('session', 'token', { ttlMs: 1000 });
    vi.advanceTimersByTime(1001);

    await expect(storage.get('session')).resolves.toBeUndefined();
    await expect(storage.has('session')).resolves.toBe(false);
    await expect(storage.keys()).resolves.toEqual([]);
  });

  it('TTL: живая запись видна до срока', async () => {
    vi.useFakeTimers();
    const storage = createMemoryStorage();

    await storage.set('session', 'token', { ttlMs: 1000 });
    vi.advanceTimersByTime(999);

    await expect(storage.get('session')).resolves.toBe('token');
  });

  it('sweep удаляет просроченные ключи, к которым не обращались', async () => {
    vi.useFakeTimers();
    const storage = new MemoryStorage({ sweepEvery: 1 });

    await storage.set('a', 1, { ttlMs: 10 });
    vi.advanceTimersByTime(11);

    expect(storage.size).toBe(1); // запись ещё лежит, но уже протухла
    await storage.set('b', 2); // set #2 запускает sweep
    expect(storage.size).toBe(1); // остался только b
    await expect(storage.get('b')).resolves.toBe(2);
  });

  it('sweep можно вызвать вручную', async () => {
    vi.useFakeTimers();
    const storage = new MemoryStorage();

    await storage.set('a', 1, { ttlMs: 10 });
    vi.advanceTimersByTime(11);

    expect(storage.sweep()).toBe(1);
    expect(storage.size).toBe(0);
  });

  it('невалидный TTL — RangeError', () => {
    const storage = createMemoryStorage();

    expect(() => storage.set('x', 1, { ttlMs: 0 })).toThrow(RangeError);
    expect(() => storage.set('x', 1, { ttlMs: -1 })).toThrow(RangeError);
    expect(() => storage.set('x', 1, { ttlMs: Number.NaN })).toThrow(RangeError);
  });
});

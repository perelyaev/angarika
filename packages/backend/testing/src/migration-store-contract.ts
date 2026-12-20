import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/** Структурные копии контракта `@angarika/db`: сьют не тянет пакет. */
export interface MigrationRecordLike {
  readonly id: string;
  readonly checksum: string;
  readonly appliedAt: string;
  readonly executionMs: number;
}

export interface MigrationDriverLike {
  exec(sql: string): Promise<void>;
  record(record: MigrationRecordLike): Promise<void>;
  remove(id: string): Promise<void>;
}

export interface MigrationStoreLike {
  setup(): Promise<void>;
  applied(): Promise<readonly MigrationRecordLike[]>;
  transaction<T>(work: (driver: MigrationDriverLike) => Promise<T>): Promise<T>;
}

export interface MigrationStoreContractOptions {
  readonly create: () => MigrationStoreLike | Promise<MigrationStoreLike>;
  readonly cleanup?: (store: MigrationStoreLike) => void | Promise<void>;
}

function record(id: string): MigrationRecordLike {
  return {
    id,
    checksum: `checksum-${id}`,
    appliedAt: '2026-12-20T00:00:00.000Z',
    executionMs: 1,
  };
}

/**
 * Контракт `MigrationStore`: журнал применённых миграций и атомарная
 * транзакция, в которой `exec`/`record`/`remove` фиксируются вместе.
 */
export function describeMigrationStoreContract(
  label: string,
  options: MigrationStoreContractOptions,
): void {
  describe(`MigrationStore contract: ${label}`, () => {
    let store: MigrationStoreLike;

    beforeEach(async () => {
      store = await options.create();
      await store.setup();
    });

    afterEach(async () => {
      await options.cleanup?.(store);
    });

    it('setup идемпотентен, applied пуст на новом журнале', async () => {
      await store.setup();
      await expect(store.applied()).resolves.toEqual([]);
    });

    it('транзакция коммитит записи в порядке применения', async () => {
      await store.transaction(async (driver) => {
        await driver.exec('CREATE TABLE IF NOT EXISTS contract_probe (id INTEGER)');
        await driver.record(record('001_first'));
      });
      await store.transaction(async (driver) => {
        await driver.record(record('002_second'));
      });

      const applied = await store.applied();
      expect(applied.map((entry) => entry.id)).toEqual(['001_first', '002_second']);
      expect(applied[0]).toMatchObject({ checksum: 'checksum-001_first', executionMs: 1 });
    });

    it('падение работы откатывает записи транзакции', async () => {
      await store.transaction(async (driver) => {
        await driver.record(record('001_committed'));
      });

      await expect(
        store.transaction(async (driver) => {
          await driver.exec('CREATE TABLE IF NOT EXISTS contract_rolled_back (id INTEGER)');
          await driver.record(record('002_rolled_back'));
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');

      await expect(store.applied()).resolves.toEqual([record('001_committed')]);
    });

    it('remove внутри транзакции удаляет запись', async () => {
      await store.transaction(async (driver) => {
        await driver.record(record('001_keep'));
        await driver.record(record('002_drop'));
        await driver.remove('002_drop');
      });

      await expect(store.applied()).resolves.toEqual([record('001_keep')]);
    });
  });
}

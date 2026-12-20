import type {
  MigrationDriverLike,
  MigrationRecordLike,
  MigrationStoreLike,
} from './migration-store-contract.js';

/**
 * Memory-реализация `MigrationStore` для тестов и разработки.
 *
 * `exec` не исполняет SQL: сьют проверяет журнал и атомарность транзакции,
 * а не поведение конкретной СУБД.
 */
export class MemoryMigrationStore implements MigrationStoreLike {
  readonly #records: MigrationRecordLike[] = [];
  readonly #executed: string[] = [];

  async setup(): Promise<void> {
    // Журнал живёт в памяти; setup идемпотентен по определению.
  }

  applied(): Promise<readonly MigrationRecordLike[]> {
    return Promise.resolve(this.#records.map((entry) => ({ ...entry })));
  }

  async transaction<T>(work: (driver: MigrationDriverLike) => Promise<T>): Promise<T> {
    const pending = this.#records.map((entry) => ({ ...entry }));
    const driver: MigrationDriverLike = {
      exec: (sql) => {
        this.#executed.push(sql);
        return Promise.resolve();
      },
      record: (entry) => {
        const index = pending.findIndex((candidate) => candidate.id === entry.id);
        if (index === -1) pending.push({ ...entry });
        else pending[index] = { ...entry };
        return Promise.resolve();
      },
      remove: (id) => {
        const index = pending.findIndex((candidate) => candidate.id === id);
        if (index !== -1) pending.splice(index, 1);
        return Promise.resolve();
      },
    };

    const result = await work(driver);
    this.#records.splice(0, this.#records.length, ...pending);
    return result;
  }

  /** SQL, переданный в `exec` (для собственных тестов адаптера). */
  executed(): readonly string[] {
    return [...this.#executed];
  }
}

export function createMemoryMigrationStore(): MemoryMigrationStore {
  return new MemoryMigrationStore();
}

import type {
  SettingsStore,
  SettingsStoreRecord,
  SettingsStoreUpdate,
  SettingsStoreWriteResult,
} from './types.js';
import { isPlainRecord } from './validation.js';

interface MemoryRecord {
  values: Record<string, unknown>;
  version: number;
  updatedAt: string | null;
}

function cloneValues(values: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values)) {
    copy[key] = structuredClone(value);
  }
  return copy;
}

/** Адаптер для тестов и встраиваемых сценариев без файла БД. */
export class MemorySettingsStore implements SettingsStore {
  readonly #records = new Map<string, MemoryRecord>();

  read(namespace: string): Promise<SettingsStoreRecord> {
    const record = this.#records.get(namespace);
    if (record === undefined) {
      return Promise.resolve({ values: {}, version: 0, updatedAt: null });
    }
    return Promise.resolve({
      values: cloneValues(record.values),
      version: record.version,
      updatedAt: record.updatedAt,
    });
  }

  compareAndSet(namespace: string, update: SettingsStoreUpdate): Promise<SettingsStoreWriteResult> {
    if (!isPlainRecord(update.values)) {
      throw new TypeError('MemorySettingsStore: values должен быть объектом');
    }
    const current = this.#records.get(namespace)?.version ?? 0;
    if (current !== update.expectedVersion) {
      return Promise.resolve({ ok: false, currentVersion: current });
    }
    const nextVersion = current + 1;
    this.#records.set(namespace, {
      values: cloneValues(update.values),
      version: nextVersion,
      updatedAt: update.updatedAt,
    });
    return Promise.resolve({ ok: true, version: nextVersion });
  }
}

export function createMemorySettingsStore(): MemorySettingsStore {
  return new MemorySettingsStore();
}

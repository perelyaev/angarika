import type { OfflineMethod, OfflineMutationRecord, OfflineStatus } from './contract.js';
import { hashBody } from './contract.js';

export interface NewMutation {
  readonly id: string;
  readonly method: OfflineMethod;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | Uint8Array;
  readonly requestId: string;
  readonly idempotencyKey: string;
  readonly dedupeKey?: string;
  readonly needsAuth: boolean;
  readonly enqueuedAt: number;
  readonly scope?: string;
  readonly bodyHash?: string;
}

export interface OfflineStore {
  add(mutation: NewMutation): Promise<OfflineMutationRecord>;
  listPending(scope?: string): Promise<OfflineMutationRecord[]>;
  listAll(): Promise<OfflineMutationRecord[]>;
  countPending(scope?: string): Promise<number>;
  get(id: string): Promise<OfflineMutationRecord | undefined>;
  put(record: OfflineMutationRecord): Promise<void>;
  clear(scope?: string): Promise<number>;
  discard(id: string): Promise<void>;
  prune(before: number, statuses: readonly OfflineStatus[], scope?: string): Promise<number>;
  acquireClaim?(owner: string, now: number, ttlMs: number): Promise<boolean>;
  renewClaim?(owner: string, now: number, ttlMs: number): Promise<void>;
  releaseClaim?(owner: string): Promise<void>;
}

const STORE = 'mutations';
const META = 'meta';
const SEQ_KEY = 'seq';
const CLAIM_KEY = 'claim';
const DB_VERSION = 3;

interface ClaimMeta {
  readonly key: typeof CLAIM_KEY;
  readonly owner: string;
  readonly expiresAt: number;
}

function recordBodyHash(record: OfflineMutationRecord): string {
  const stored = (record as unknown as { bodyHash?: string }).bodyHash;
  return stored ?? hashBody(record.body);
}

function legacyDedupeKey(
  record: Pick<OfflineMutationRecord, 'method' | 'url' | 'idempotencyKey'>,
): string {
  return `${record.method} ${record.url} ${record.idempotencyKey}`;
}

function hasVerifiableBody(record: OfflineMutationRecord): boolean {
  const stored = (record as unknown as { bodyHash?: string }).bodyHash;
  return stored !== undefined || record.body !== '' || record.status !== 'sent';
}

function migrateExisting(
  existing: OfflineMutationRecord,
  mutation: NewMutation,
): OfflineMutationRecord | null {
  if (hasVerifiableBody(existing) && recordBodyHash(existing) !== hashBody(mutation.body)) {
    return null;
  }
  const storedHash = (existing as unknown as { bodyHash?: string }).bodyHash;
  return {
    ...normalizeRecord(existing),
    ...(mutation.dedupeKey === undefined ? {} : { dedupeKey: mutation.dedupeKey }),
    ...(storedHash === undefined && hasVerifiableBody(existing)
      ? { bodyHash: hashBody(existing.body) }
      : {}),
  };
}

function differsFromExisting(
  existing: OfflineMutationRecord,
  migrated: OfflineMutationRecord,
): boolean {
  return (
    (existing as unknown as { dedupeKey?: string }).dedupeKey !== migrated.dedupeKey ||
    (existing as unknown as { bodyHash?: string }).bodyHash !== migrated.bodyHash ||
    (existing as unknown as { scope?: string }).scope !== migrated.scope
  );
}

function normalizeRecord(record: OfflineMutationRecord): OfflineMutationRecord {
  const scope = (record as unknown as { scope?: string }).scope;
  return { ...record, scope: scope ?? '' };
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error ?? new Error('indexedDB request failed'));
    };
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => {
      resolve();
    };
    tx.onerror = () => {
      reject(tx.error ?? new Error('indexedDB transaction failed'));
    };
    tx.onabort = () => {
      reject(tx.error ?? new Error('indexedDB transaction aborted'));
    };
  });
}

export function createMemoryOfflineStore(): OfflineStore {
  const records = new Map<string, OfflineMutationRecord>();
  const dedupe = new Map<string, string>();
  let seq = 0;
  let claim: { owner: string; expiresAt: number } | undefined;

  return {
    add(mutation) {
      if (mutation.dedupeKey !== undefined) {
        const legacyKey = legacyDedupeKey(mutation);
        let existing: OfflineMutationRecord | undefined;
        const existingId = dedupe.get(mutation.dedupeKey);
        if (existingId !== undefined) existing = records.get(existingId);
        if (existing === undefined) {
          const targetScope = mutation.scope ?? '';
          for (const candidate of records.values()) {
            if (
              candidate.dedupeKey === legacyKey &&
              normalizeRecord(candidate).scope === targetScope
            ) {
              existing = candidate;
              break;
            }
          }
        }
        if (existing !== undefined) {
          if (normalizeRecord(existing).scope !== (mutation.scope ?? '')) existing = undefined;
        }
        if (existing !== undefined) {
          const migrated = migrateExisting(existing, mutation);
          if (migrated === null) {
            return Promise.reject(
              new TypeError('offline: idempotencyKey уже использован с другим телом'),
            );
          }
          if (differsFromExisting(existing, migrated)) records.set(migrated.id, migrated);
          dedupe.set(mutation.dedupeKey, migrated.id);
          return Promise.resolve(migrated);
        }
      }
      seq += 1;
      const record: OfflineMutationRecord = {
        ...mutation,
        bodyHash: mutation.bodyHash ?? hashBody(mutation.body),
        scope: mutation.scope ?? '',
        seq,
        attempts: 0,
        status: 'pending',
        reason: '',
        statusCode: 0,
        responseBody: '',
        nextAttemptAt: 0,
      };
      records.set(record.id, record);
      if (mutation.dedupeKey !== undefined) dedupe.set(mutation.dedupeKey, record.id);
      return Promise.resolve(record);
    },
    listPending(scope) {
      return Promise.resolve(
        [...records.values()]
          .filter(
            (record) =>
              record.status === 'pending' && (scope === undefined || record.scope === scope),
          )
          .sort((left, right) => left.seq - right.seq),
      );
    },
    listAll() {
      return Promise.resolve([...records.values()].sort((left, right) => left.seq - right.seq));
    },
    countPending(scope) {
      return this.listPending(scope).then((records) => records.length);
    },
    get(id) {
      const record = records.get(id);
      return Promise.resolve(record === undefined ? undefined : normalizeRecord(record));
    },
    put(record) {
      records.set(record.id, normalizeRecord(record));
      return Promise.resolve();
    },
    clear(scope) {
      let removed = 0;
      for (const [id, record] of records) {
        if (scope === undefined || record.scope === scope) {
          records.delete(id);
          removed += 1;
        }
      }
      return Promise.resolve(removed);
    },
    discard(id) {
      records.delete(id);
      return Promise.resolve();
    },
    prune(before, statuses, scope) {
      let removed = 0;
      for (const [id, record] of records) {
        if (
          statuses.includes(record.status) &&
          record.enqueuedAt < before &&
          (scope === undefined || record.scope === scope)
        ) {
          records.delete(id);
          removed += 1;
        }
      }
      return Promise.resolve(removed);
    },
    acquireClaim(owner, now, ttlMs) {
      if (claim !== undefined) {
        if (claim.expiresAt > now && claim.owner !== owner) return Promise.resolve(false);
      }
      claim = { owner, expiresAt: now + ttlMs };
      return Promise.resolve(true);
    },
    renewClaim(owner, now, ttlMs) {
      if (claim !== undefined) {
        if (claim.owner === owner) claim = { owner, expiresAt: now + ttlMs };
      }
      return Promise.resolve();
    },
    releaseClaim(owner) {
      if (claim !== undefined) {
        if (claim.owner === owner) claim = undefined;
      }
      return Promise.resolve();
    },
  };
}

export async function openIndexedDbOfflineStore(
  factory: IDBFactory | undefined,
  name = 'angarika-offline',
): Promise<OfflineStore | null> {
  if (factory === undefined) return null;

  const open = factory.open(name, DB_VERSION);
  let blocked = false;
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    open.onupgradeneeded = () => {
      const db = open.result;
      let mutations: IDBObjectStore | undefined;
      if (!db.objectStoreNames.contains(STORE)) {
        mutations = db.createObjectStore(STORE, { keyPath: 'id' });
        mutations.createIndex('seq', 'seq', { unique: true });
      } else if (open.transaction !== null) {
        mutations = open.transaction.objectStore(STORE);
      }
      if (mutations !== undefined) {
        if (!mutations.indexNames.contains('dedupeKey')) {
          mutations.createIndex('dedupeKey', 'dedupeKey', { unique: true });
        }
        if (!mutations.indexNames.contains('status')) {
          mutations.createIndex('status', 'status');
        }
      }
      if (!db.objectStoreNames.contains(META)) {
        db.createObjectStore(META, { keyPath: 'key' });
      }
    };
    open.onsuccess = () => {
      const db = open.result;
      if (blocked) {
        db.close();
        return;
      }
      db.onversionchange = () => {
        db.close();
      };
      resolve(db);
    };
    open.onerror = () => {
      reject(open.error ?? new Error('indexedDB open failed'));
    };
    open.onblocked = () => {
      blocked = true;
      reject(new Error('indexedDB open blocked: закройте старые вкладки'));
    };
  });

  const store: OfflineStore = {
    add(mutation) {
      return new Promise<OfflineMutationRecord>((resolve, reject) => {
        const tx = database.transaction([STORE, META], 'readwrite');
        const meta = tx.objectStore(META);
        const mutations = tx.objectStore(STORE);
        let record: OfflineMutationRecord | undefined;
        let failure: Error | undefined;

        const insert = (): void => {
          const seqRequest = meta.get(SEQ_KEY);
          seqRequest.onsuccess = () => {
            const current =
              (seqRequest.result as { readonly value?: number } | undefined)?.value ?? 0;
            const next = current + 1;
            meta.put({ key: SEQ_KEY, value: next });
            record = {
              ...mutation,
              bodyHash: mutation.bodyHash ?? hashBody(mutation.body),
              scope: mutation.scope ?? '',
              seq: next,
              attempts: 0,
              status: 'pending',
              reason: '',
              statusCode: 0,
              responseBody: '',
              nextAttemptAt: 0,
            };
            mutations.add(record);
          };
        };

        if (mutation.dedupeKey !== undefined) {
          const handleExisting = (existing: OfflineMutationRecord): void => {
            if (normalizeRecord(existing).scope !== (mutation.scope ?? '')) {
              insert();
              return;
            }
            const migrated = migrateExisting(existing, mutation);
            if (migrated === null) {
              failure = new TypeError('offline: idempotencyKey уже использован с другим телом');
              tx.abort();
              return;
            }
            if (differsFromExisting(existing, migrated)) mutations.put(migrated);
            record = migrated;
          };
          const lookupLegacy = (): void => {
            const legacyKey = legacyDedupeKey(mutation);
            const legacy = mutations.index('dedupeKey').get(legacyKey);
            legacy.onsuccess = () => {
              const existing = legacy.result as OfflineMutationRecord | undefined;
              if (
                existing === undefined ||
                normalizeRecord(existing).scope !== (mutation.scope ?? '')
              ) {
                insert();
              } else {
                handleExisting(existing);
              }
            };
          };
          const lookup = mutations.index('dedupeKey').get(mutation.dedupeKey);
          lookup.onsuccess = () => {
            const existing = lookup.result as OfflineMutationRecord | undefined;
            if (existing === undefined) lookupLegacy();
            else handleExisting(existing);
          };
        } else {
          insert();
        }

        tx.oncomplete = () => {
          if (record === undefined) {
            reject(new Error('indexedDB: seq не выделен'));
          } else {
            resolve(record);
          }
        };
        tx.onerror = () => {
          reject(failure ?? tx.error ?? new Error('indexedDB add failed'));
        };
        tx.onabort = () => {
          reject(failure ?? tx.error ?? new Error('indexedDB add aborted'));
        };
      });
    },
    async listPending(scope) {
      const tx = database.transaction(STORE, 'readonly');
      const records = await requestResult(
        tx.objectStore(STORE).index('status').getAll('pending') as IDBRequest<
          OfflineMutationRecord[]
        >,
      );
      return records
        .map(normalizeRecord)
        .filter((record) => scope === undefined || record.scope === scope)
        .sort((left, right) => left.seq - right.seq);
    },
    async listAll() {
      const tx = database.transaction(STORE, 'readonly');
      const records = await requestResult(
        tx.objectStore(STORE).getAll() as IDBRequest<OfflineMutationRecord[]>,
      );
      return records.map(normalizeRecord).sort((left, right) => left.seq - right.seq);
    },
    async countPending(scope) {
      return (await store.listPending(scope)).length;
    },
    async get(id) {
      const tx = database.transaction(STORE, 'readonly');
      const record = await requestResult(
        tx.objectStore(STORE).get(id) as IDBRequest<OfflineMutationRecord | undefined>,
      );
      return record === undefined ? undefined : normalizeRecord(record);
    },
    async put(record) {
      const tx = database.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(normalizeRecord(record));
      await transactionDone(tx);
    },
    async clear(scope) {
      const tx = database.transaction(STORE, 'readwrite');
      const mutations = tx.objectStore(STORE);
      const all = await requestResult(mutations.getAll() as IDBRequest<OfflineMutationRecord[]>);
      let removed = 0;
      for (const record of all) {
        if (scope === undefined || normalizeRecord(record).scope === scope) {
          mutations.delete(record.id);
          removed += 1;
        }
      }
      await transactionDone(tx);
      return removed;
    },
    async discard(id) {
      const tx = database.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(id);
      await transactionDone(tx);
    },
    async prune(before, statuses, scope) {
      const tx = database.transaction(STORE, 'readwrite');
      const mutations = tx.objectStore(STORE);
      const all = await requestResult(mutations.getAll() as IDBRequest<OfflineMutationRecord[]>);
      let removed = 0;
      for (const record of all) {
        if (
          statuses.includes(record.status) &&
          record.enqueuedAt < before &&
          (scope === undefined || normalizeRecord(record).scope === scope)
        ) {
          mutations.delete(record.id);
          removed += 1;
        }
      }
      await transactionDone(tx);
      return removed;
    },
    async acquireClaim(owner, now, ttlMs) {
      const tx = database.transaction(META, 'readwrite');
      const meta = tx.objectStore(META);
      const existing = await requestResult(
        meta.get(CLAIM_KEY) as IDBRequest<ClaimMeta | undefined>,
      );
      if (existing !== undefined && existing.expiresAt > now && existing.owner !== owner) {
        return false;
      }
      meta.put({ key: CLAIM_KEY, owner, expiresAt: now + ttlMs });
      await transactionDone(tx);
      return true;
    },
    async renewClaim(owner, now, ttlMs) {
      const tx = database.transaction(META, 'readwrite');
      const meta = tx.objectStore(META);
      const existing = await requestResult(
        meta.get(CLAIM_KEY) as IDBRequest<ClaimMeta | undefined>,
      );
      if (existing !== undefined) {
        if (existing.owner === owner) {
          meta.put({ key: CLAIM_KEY, owner, expiresAt: now + ttlMs });
        }
      }
      await transactionDone(tx);
    },
    async releaseClaim(owner) {
      const tx = database.transaction(META, 'readwrite');
      const meta = tx.objectStore(META);
      const existing = await requestResult(
        meta.get(CLAIM_KEY) as IDBRequest<ClaimMeta | undefined>,
      );
      if (existing !== undefined) {
        if (existing.owner === owner) meta.delete(CLAIM_KEY);
      }
      await transactionDone(tx);
    },
  };

  return store;
}

/** Терминальные статусы для UI. */
export function isTerminal(status: OfflineStatus): boolean {
  return status === 'sent' || status === 'failed';
}

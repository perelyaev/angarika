import type { OfflineMethod, OfflineMutationRecord, OfflineStatus } from './contract.js';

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
}

export interface OfflineStore {
  add(mutation: NewMutation): Promise<OfflineMutationRecord>;
  listPending(): Promise<OfflineMutationRecord[]>;
  get(id: string): Promise<OfflineMutationRecord | undefined>;
  put(record: OfflineMutationRecord): Promise<void>;
  countPending(): Promise<number>;
  acquireClaim?(owner: string, now: number, ttlMs: number): Promise<boolean>;
  renewClaim?(owner: string, now: number, ttlMs: number): Promise<void>;
  releaseClaim?(owner: string): Promise<void>;
}

const STORE = 'mutations';
const META = 'meta';
const SEQ_KEY = 'seq';
const CLAIM_KEY = 'claim';

interface ClaimMeta {
  readonly key: typeof CLAIM_KEY;
  readonly owner: string;
  readonly expiresAt: number;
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
        const existingId = dedupe.get(mutation.dedupeKey);
        if (existingId !== undefined) {
          const existing = records.get(existingId);
          if (existing !== undefined) return Promise.resolve(existing);
        }
      }
      seq += 1;
      const record: OfflineMutationRecord = {
        ...mutation,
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
    listPending() {
      return Promise.resolve(
        [...records.values()]
          .filter((record) => record.status === 'pending')
          .sort((left, right) => left.seq - right.seq),
      );
    },
    get(id) {
      return Promise.resolve(records.get(id));
    },
    put(record) {
      records.set(record.id, record);
      return Promise.resolve();
    },
    countPending() {
      return Promise.resolve(
        [...records.values()].filter((record) => record.status === 'pending').length,
      );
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

  const open = factory.open(name, 2);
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
      if (mutations !== undefined && !mutations.indexNames.contains('dedupeKey')) {
        mutations.createIndex('dedupeKey', 'dedupeKey', { unique: true });
      }
      if (!db.objectStoreNames.contains(META)) {
        db.createObjectStore(META, { keyPath: 'key' });
      }
    };
    open.onsuccess = () => {
      resolve(open.result);
    };
    open.onerror = () => {
      reject(open.error ?? new Error('indexedDB open failed'));
    };
  });

  const store: OfflineStore = {
    add(mutation) {
      return new Promise<OfflineMutationRecord>((resolve, reject) => {
        const tx = database.transaction([STORE, META], 'readwrite');
        const meta = tx.objectStore(META);
        const mutations = tx.objectStore(STORE);
        let record: OfflineMutationRecord | undefined;

        const insert = (): void => {
          const seqRequest = meta.get(SEQ_KEY);
          seqRequest.onsuccess = () => {
            const current =
              (seqRequest.result as { readonly value?: number } | undefined)?.value ?? 0;
            const next = current + 1;
            meta.put({ key: SEQ_KEY, value: next });
            record = {
              ...mutation,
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
          const lookup = mutations.index('dedupeKey').get(mutation.dedupeKey);
          lookup.onsuccess = () => {
            const existing = lookup.result as OfflineMutationRecord | undefined;
            if (existing === undefined) {
              insert();
            } else {
              record = existing;
            }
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
          reject(tx.error ?? new Error('indexedDB add failed'));
        };
        tx.onabort = () => {
          reject(tx.error ?? new Error('indexedDB add aborted'));
        };
      });
    },
    async listPending() {
      const tx = database.transaction(STORE, 'readonly');
      const records = await requestResult(
        tx.objectStore(STORE).index('seq').getAll() as IDBRequest<OfflineMutationRecord[]>,
      );
      return records
        .filter((record) => record.status === 'pending')
        .sort((left, right) => left.seq - right.seq);
    },
    async get(id) {
      const tx = database.transaction(STORE, 'readonly');
      return requestResult(
        tx.objectStore(STORE).get(id) as IDBRequest<OfflineMutationRecord | undefined>,
      );
    },
    async put(record) {
      const tx = database.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(record);
      await transactionDone(tx);
    },
    async countPending() {
      return (await store.listPending()).length;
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

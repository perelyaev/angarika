/* eslint-disable @typescript-eslint/require-await -- синхронный адаптер возвращает Promise по async-контракту порта. */
export type JsonValue =
  string | number | boolean | null | JsonValue[] | { readonly [key: string]: JsonValue };

export interface OutboxMessageInput {
  readonly topic: string;
  readonly payload: JsonValue;
  /** Когда сообщение можно забрать; по умолчанию — сразу. */
  readonly availableAt?: number;
  readonly maxAttempts?: number;
}

export interface OutboxMessage {
  readonly id: string;
  readonly topic: string;
  readonly payload: JsonValue;
  readonly createdAt: number;
  readonly availableAt: number;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly lastError: string | null;
}

export interface OutboxStats {
  readonly pending: number;
  readonly ready: number;
  readonly dead: number;
}

/**
 * Транзакционный outbox: сообщение пишется вместе с доменной операцией,
 * доставляется at-least-once, после `maxAttempts` уходит в dead.
 */
export interface OutboxStorePort {
  enqueue(input: OutboxMessageInput, now?: number): Promise<OutboxMessage>;
  /** Резервирует до `limit` готовых сообщений; повторный claim не отдаёт их. */
  claim(limit: number, now?: number): Promise<readonly OutboxMessage[]>;
  complete(id: string): Promise<void>;
  /** Ошибка обработки: увеличивает попытки и откладывает retry. */
  fail(id: string, error: string, retryAt: number): Promise<void>;
  listDead(limit: number): Promise<readonly OutboxMessage[]>;
  stats(now?: number): Promise<OutboxStats>;
}

export interface MemoryOutboxOptions {
  /** Сколько держать claim до автоматического возврата сообщения. */
  readonly leaseMs?: number;
  readonly defaultMaxAttempts?: number;
  readonly now?: () => number;
}

const DEFAULT_LEASE_MS = 30_000;
const DEFAULT_MAX_ATTEMPTS = 5;

interface StoredMessage {
  readonly id: string;
  readonly topic: string;
  readonly payload: JsonValue;
  readonly createdAt: number;
  availableAt: number;
  attempts: number;
  readonly maxAttempts: number;
  lastError: string | null;
  claimedUntil: number;
  completed: boolean;
}

/** In-memory outbox для тестов и приложений без внешней очереди. */
export class MemoryOutbox implements OutboxStorePort {
  readonly #messages = new Map<string, StoredMessage>();
  readonly #leaseMs: number;
  readonly #defaultMaxAttempts: number;
  readonly #now: () => number;
  #sequence = 0;

  constructor(options: MemoryOutboxOptions = {}) {
    this.#leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
    this.#defaultMaxAttempts = options.defaultMaxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.#now = options.now ?? Date.now;
  }

  async enqueue(input: OutboxMessageInput, now = this.#now()): Promise<OutboxMessage> {
    if (input.topic.trim() === '') throw new TypeError('outbox: topic не может быть пустым');
    const maxAttempts = input.maxAttempts ?? this.#defaultMaxAttempts;
    if (!Number.isSafeInteger(maxAttempts) || maxAttempts <= 0) {
      throw new RangeError('outbox: maxAttempts должен быть положительным целым');
    }
    this.#sequence += 1;
    const message: StoredMessage = {
      id: `outbox-${String(this.#sequence)}`,
      topic: input.topic,
      payload: input.payload,
      createdAt: now,
      availableAt: input.availableAt ?? now,
      attempts: 0,
      maxAttempts,
      lastError: null,
      claimedUntil: 0,
      completed: false,
    };
    this.#messages.set(message.id, message);
    return publicMessage(message);
  }

  async claim(limit: number, now = this.#now()): Promise<readonly OutboxMessage[]> {
    if (!Number.isSafeInteger(limit) || limit <= 0) return [];
    const ready = [...this.#messages.values()]
      .filter(
        (message) =>
          !message.completed &&
          message.attempts < message.maxAttempts &&
          message.availableAt <= now &&
          message.claimedUntil <= now,
      )
      .sort(
        (left, right) => left.availableAt - right.availableAt || left.createdAt - right.createdAt,
      )
      .slice(0, limit);
    for (const message of ready) {
      message.attempts += 1;
      message.claimedUntil = now + this.#leaseMs;
    }
    return ready.map(publicMessage);
  }

  async complete(id: string): Promise<void> {
    const message = this.#messages.get(id);
    if (message === undefined) return;
    message.completed = true;
    this.#messages.delete(id);
  }

  async fail(id: string, error: string, retryAt: number): Promise<void> {
    const message = this.#messages.get(id);
    if (message === undefined) return;
    message.lastError = error;
    message.availableAt = retryAt;
    message.claimedUntil = 0;
  }

  async listDead(limit: number): Promise<readonly OutboxMessage[]> {
    if (!Number.isSafeInteger(limit) || limit <= 0) return [];
    return [...this.#messages.values()]
      .filter((message) => !message.completed && message.attempts >= message.maxAttempts)
      .sort((left, right) => left.createdAt - right.createdAt)
      .slice(0, limit)
      .map(publicMessage);
  }

  async stats(now = this.#now()): Promise<OutboxStats> {
    let pending = 0;
    let ready = 0;
    let dead = 0;
    for (const message of this.#messages.values()) {
      if (message.completed) continue;
      if (message.attempts >= message.maxAttempts) {
        dead += 1;
        continue;
      }
      pending += 1;
      if (message.availableAt <= now && message.claimedUntil <= now) ready += 1;
    }
    return { pending, ready, dead };
  }
}

function publicMessage(message: StoredMessage): OutboxMessage {
  return {
    id: message.id,
    topic: message.topic,
    payload: message.payload,
    createdAt: message.createdAt,
    availableAt: message.availableAt,
    attempts: message.attempts,
    maxAttempts: message.maxAttempts,
    lastError: message.lastError,
  };
}

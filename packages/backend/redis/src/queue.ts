import { randomUUID } from 'node:crypto';
import type {
  DeadLetter,
  DeadLetterListOptions,
  DeadLetterPage,
  DeadLetterQueuePort,
  QueueConsumeOptions,
  QueueConsumer,
  QueueHandler,
  QueueStats,
  QueueTask,
} from '@angarika/db';
import { assertQueuePayloadBytes, QueueAckError } from '@angarika/db';
import {
  resolveEvalStyle,
  runEvalScript,
  type RedisEvalClient,
  type RedisEvalStyle,
} from './client.js';

const DEFAULT_QUEUE = 'default';
const DEFAULT_PREFIX = 'angarika:queue:';
const DEFAULT_VISIBILITY_TIMEOUT_MS = 300_000;
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_POLL_INTERVAL_MS = 100;
const DEFAULT_BATCH_SIZE = 20;
const DEFAULT_DRAIN_TIMEOUT_MS = 10_000;
const DEFAULT_FAILED_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const BACKOFF_BASE_MS = '1000';
const BACKOFF_CAP_MS = '60000';

interface QueueScript {
  readonly name: string;
  readonly lua: string;
  readonly numberOfKeys: number;
}

const JOB_FIELDS = [
  'name',
  'payload',
  'attempts',
  'maxAttempts',
  'reservedBy',
  'error',
  'createdAt',
  'updatedAt',
] as const;

function deleteJobFields(key: string, prefix: string): string {
  const fields = JOB_FIELDS.map((field) => `${prefix}..'${field}'`).join(', ');
  return `redis.call('HDEL', ${key}, ${fields})`;
}

/**
 * Все скрипты получают пять ключей в одном порядке:
 * ready, reserved, dead, jobs, deadData. Это cluster-safe: job-id не
 * превращается в отдельный ключ.
 */
const KEYSETS = {
  // ready ZSET: score = available_at
  ready: '1',
  // reserved ZSET: score = reserved_until
  reserved: '2',
  // dead ZSET: score = failed_at
  dead: '3',
  // jobs HASH: <id>:<field>
  jobs: '4',
  // deadData HASH: <id>:<field>
  deadData: '5',
} as const;

export const QUEUE_SCRIPTS = {
  enqueue: {
    name: 'enqueue',
    numberOfKeys: 5,
    lua: `
local id = ARGV[1]
local p = id .. ':'
redis.call('HSET', KEYS[${KEYSETS.jobs}],
  p..'name', ARGV[2], p..'payload', ARGV[3], p..'attempts', '0',
  p..'maxAttempts', ARGV[4], p..'reservedBy', '', p..'error', '',
  p..'createdAt', ARGV[6], p..'updatedAt', ARGV[6])
redis.call('ZADD', KEYS[${KEYSETS.ready}], ARGV[5], id)
return 1
`,
  },

  claim: {
    name: 'claim',
    numberOfKeys: 5,
    lua: `
local now = tonumber(ARGV[1])
local visibility = tonumber(ARGV[2])
local batch = tonumber(ARGV[3])
local consumer = ARGV[4]
local cutoff = ARGV[5]

-- TTL журнала: не больше 1000 записей за один claim, остальное — следующие.
local deadIds = redis.call('ZRANGEBYSCORE', KEYS[${KEYSETS.dead}],
  '-inf', cutoff, 'LIMIT', 0, 1000)
for _, id in ipairs(deadIds) do
  local p = id .. ':'
  redis.call('HDEL', KEYS[${KEYSETS.deadData}], p..'name', p..'payload', p..'attempts', p..'error')
  redis.call('ZREM', KEYS[${KEYSETS.dead}], id)
end

-- Просроченные reserved: в DLQ или обратно в ready.
local expired = redis.call('ZRANGEBYSCORE', KEYS[${KEYSETS.reserved}], '-inf', now, 'LIMIT', 0, batch)
for _, id in ipairs(expired) do
  local p = id .. ':'
  local attempts = tonumber(redis.call('HGET', KEYS[${KEYSETS.jobs}], p..'attempts') or '0')
  local maxAttempts = tonumber(redis.call('HGET', KEYS[${KEYSETS.jobs}], p..'maxAttempts') or '0')
  if attempts >= maxAttempts then
    local values = redis.call('HMGET', KEYS[${KEYSETS.jobs}],
      p..'name', p..'payload', p..'attempts', p..'error')
    redis.call('HSET', KEYS[${KEYSETS.deadData}],
      p..'name', values[1] or '', p..'payload', values[2] or '',
      p..'attempts', values[3] or '', p..'error', 'visibility-timeout')
    redis.call('ZADD', KEYS[${KEYSETS.dead}], now, id)
    ${deleteJobFields('KEYS[4]', 'p')}
  else
    redis.call('HSET', KEYS[${KEYSETS.jobs}], p..'reservedBy', '',
      p..'error', 'visibility-timeout', p..'updatedAt', now)
    redis.call('ZADD', KEYS[${KEYSETS.ready}], now, id)
  end
  redis.call('ZREM', KEYS[${KEYSETS.reserved}], id)
end

local ready = redis.call('ZRANGEBYSCORE', KEYS[${KEYSETS.ready}], '-inf', now, 'LIMIT', 0, batch)
local out = {}
local function hex(s)
  return (string.gsub(tostring(s), '.', function(c)
    return string.format('%02x', string.byte(c))
  end))
end
for _, id in ipairs(ready) do
  local p = id .. ':'
  local name = redis.call('HGET', KEYS[${KEYSETS.jobs}], p..'name')
  redis.call('ZREM', KEYS[${KEYSETS.ready}], id)
  if name then
    local attempts = tonumber(redis.call('HGET', KEYS[${KEYSETS.jobs}], p..'attempts') or '0') + 1
    local payload = redis.call('HGET', KEYS[${KEYSETS.jobs}], p..'payload') or ''
    redis.call('HSET', KEYS[${KEYSETS.jobs}], p..'attempts', attempts,
      p..'reservedBy', consumer, p..'updatedAt', now)
    redis.call('ZADD', KEYS[${KEYSETS.reserved}], now + visibility, id)
    table.insert(out, '"'..hex(id)..'"')
    table.insert(out, '"'..hex(name)..'"')
    table.insert(out, '"'..hex(payload)..'"')
    table.insert(out, '"'..hex(attempts)..'"')
  end
end
return '['..table.concat(out, ',')..']'
`,
  },

  ack: {
    name: 'ack',
    numberOfKeys: 5,
    lua: `
local id = ARGV[1]
local consumer = ARGV[2]
local p = id .. ':'
local owner = redis.call('HGET', KEYS[${KEYSETS.jobs}], p..'reservedBy')
if owner ~= consumer then return 0 end
redis.call('ZREM', KEYS[${KEYSETS.reserved}], id)
${deleteJobFields('KEYS[4]', 'p')}
return 1
`,
  },

  nack: {
    name: 'nack',
    numberOfKeys: 5,
    lua: `
local id = ARGV[1]
local consumer = ARGV[2]
local now = tonumber(ARGV[3])
local message = ARGV[4]
local p = id .. ':'
local owner = redis.call('HGET', KEYS[${KEYSETS.jobs}], p..'reservedBy')
if owner ~= consumer then return 0 end

local attempts = tonumber(redis.call('HGET', KEYS[${KEYSETS.jobs}], p..'attempts') or '0')
local maxAttempts = tonumber(redis.call('HGET', KEYS[${KEYSETS.jobs}], p..'maxAttempts') or '0')

if attempts >= maxAttempts then
  local values = redis.call('HMGET', KEYS[${KEYSETS.jobs}],
    p..'name', p..'payload', p..'attempts')
  redis.call('HSET', KEYS[${KEYSETS.deadData}],
    p..'name', values[1] or '', p..'payload', values[2] or '',
    p..'attempts', values[3] or '', p..'error', message)
  redis.call('ZADD', KEYS[${KEYSETS.dead}], now, id)
  ${deleteJobFields('KEYS[4]', 'p')}
  redis.call('ZREM', KEYS[${KEYSETS.reserved}], id)
  return 2
end

local exponent = attempts
if exponent > 20 then exponent = 20 end
local delay = ${BACKOFF_BASE_MS} * (2 ^ exponent)
if delay > ${BACKOFF_CAP_MS} then delay = ${BACKOFF_CAP_MS} end

redis.call('HSET', KEYS[${KEYSETS.jobs}], p..'reservedBy', '', p..'error', message, p..'updatedAt', now)
redis.call('ZADD', KEYS[${KEYSETS.ready}], now + delay, id)
redis.call('ZREM', KEYS[${KEYSETS.reserved}], id)
return 1
`,
  },

  release: {
    name: 'release',
    numberOfKeys: 5,
    lua: `
local consumer = ARGV[1]
local now = tonumber(ARGV[2])
local ids = redis.call('ZRANGE', KEYS[${KEYSETS.reserved}], 0, -1)
local released = 0
for _, id in ipairs(ids) do
  local p = id .. ':'
  if redis.call('HGET', KEYS[${KEYSETS.jobs}], p..'reservedBy') == consumer then
    local attempts = tonumber(redis.call('HGET', KEYS[${KEYSETS.jobs}], p..'attempts') or '0')
    local exponent = attempts
    if exponent > 20 then exponent = 20 end
    local delay = ${BACKOFF_BASE_MS} * (2 ^ exponent)
    if delay > ${BACKOFF_CAP_MS} then delay = ${BACKOFF_CAP_MS} end
    redis.call('HSET', KEYS[${KEYSETS.jobs}], p..'reservedBy', '', p..'updatedAt', now)
    redis.call('ZADD', KEYS[${KEYSETS.ready}], now + delay, id)
    redis.call('ZREM', KEYS[${KEYSETS.reserved}], id)
    released = released + 1
  end
end
return released
`,
  },

  stats: {
    name: 'stats',
    numberOfKeys: 5,
    lua: `
return {
  redis.call('ZCARD', KEYS[${KEYSETS.ready}]),
  redis.call('ZCARD', KEYS[${KEYSETS.reserved}]),
  redis.call('ZCARD', KEYS[${KEYSETS.dead}])
}
`,
  },

  cleanupDead: {
    name: 'cleanupDead',
    numberOfKeys: 5,
    lua: `
local cutoff = ARGV[1]
local ids = redis.call('ZRANGEBYSCORE', KEYS[${KEYSETS.dead}],
  '-inf', cutoff, 'LIMIT', 0, 1000)
for _, id in ipairs(ids) do
  local p = id .. ':'
  redis.call('HDEL', KEYS[${KEYSETS.deadData}], p..'name', p..'payload', p..'attempts', p..'error')
  redis.call('ZREM', KEYS[${KEYSETS.dead}], id)
end
return #ids
`,
  },

  dlqList: {
    name: 'dlqList',
    numberOfKeys: 5,
    lua: `
local limit = tonumber(ARGV[1])
local cursorFailed = ARGV[2]
local cursorId = ARGV[3]
local out = {}
local count = 0
local function hex(s)
  return (string.gsub(tostring(s), '.', function(c)
    return string.format('%02x', string.byte(c))
  end))
end
local function add(id, failedAt)
  if count >= limit + 1 then return true end
  local p = id .. ':'
  local values = redis.call('HMGET', KEYS[${KEYSETS.deadData}],
    p..'name', p..'payload', p..'attempts', p..'error')
  if values[1] then
    table.insert(out, '"'..hex(id)..'"')
    table.insert(out, '"'..hex(values[1])..'"')
    table.insert(out, '"'..hex(values[2] or '')..'"')
    table.insert(out, '"'..hex(values[3] or '0')..'"')
    table.insert(out, '"'..hex(values[4] or '')..'"')
    table.insert(out, '"'..hex(failedAt)..'"')
    count = count + 1
  end
  return count >= limit + 1
end

if cursorFailed == '' then
  local page = redis.call('ZREVRANGE', KEYS[${KEYSETS.dead}], 0, limit, 'WITHSCORES')
  for index = 1, #page, 2 do
    if add(page[index], tonumber(page[index + 1])) then break end
  end
else
  local cf = tonumber(cursorFailed)
  -- Старшая часть группы с тем же score: id < cursorId, по убыванию id.
  local same = redis.call('ZRANGEBYSCORE', KEYS[${KEYSETS.dead}], cf, cf)
  for index = #same, 1, -1 do
    local id = same[index]
    if id < cursorId and add(id, cf) then break end
  end
  if count < limit + 1 then
    local lower = redis.call('ZREVRANGEBYSCORE', KEYS[${KEYSETS.dead}],
      '('..cursorFailed, '-inf', 'WITHSCORES', 'LIMIT', 0, limit + 1)
    for index = 1, #lower, 2 do
      if add(lower[index], tonumber(lower[index + 1])) then break end
    end
  end
end
return '['..table.concat(out, ',')..']'
`,
  },

  dlqGet: {
    name: 'dlqGet',
    numberOfKeys: 5,
    lua: `
local id = ARGV[1]
local p = id .. ':'
return redis.call('HMGET', KEYS[${KEYSETS.deadData}],
  p..'name', p..'payload', p..'attempts', p..'error')
`,
  },
} as const satisfies Record<string, QueueScript>;

export interface RedisQueueOptions {
  /** Имя очереди в общем Redis; префикс отделяет инсталляции. */
  queue?: string;
  /** Префикс ключей; по умолчанию `angarika:queue:`. */
  prefix?: string;
  /** Фиксированное окно резервирования; heartbeat пока нет. */
  visibilityTimeoutMs?: number;
  /** Сколько claim-ов выдерживает задача до DLQ. */
  maxAttempts?: number;
  /** Пауза между пустыми claim-ами. */
  pollIntervalMs?: number;
  /** Сколько задач забирать за один claim. */
  batchSize?: number;
  /** Сколько ждать in-flight при close до release. */
  drainTimeoutMs?: number;
  /** Время жизни записи в DLQ. */
  failedTtlMs?: number;
  /** Максимальный размер JSON-payload в байтах; undefined — без лимита. */
  maxPayloadBytes?: number;
  /** Источник времени для тестов. */
  now?: () => number;
  /** Форма EVAL; по умолчанию определяется по клиенту. */
  evalStyle?: RedisEvalStyle;
}

export type RedisQueueStats = QueueStats;

export class DlqNotFoundError extends Error {
  readonly code = 'dlq_not_found';

  constructor(id: string) {
    super(`dlqRequeue: запись ${id} не найдена или удалена по TTL`);
    this.name = 'DlqNotFoundError';
  }
}

export class CannotRequeueError extends Error {
  readonly code = 'raw_payload';

  constructor(id: string) {
    super(`dlqRequeue: payload записи ${id} не является JSON`);
    this.name = 'CannotRequeueError';
  }
}

interface ClaimedJob {
  readonly id: string;
  readonly name: string;
  readonly payload: string;
  readonly attempts: number;
}

interface ConsumerState {
  done: Promise<void>;
  stopRequested: boolean;
}

function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`Queue: ${name} должен быть положительным целым`);
  }
}

function assertNonNegativeInteger(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`Queue: ${name} должен быть неотрицательным целым`);
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message === '' ? error.name : error.message;
  return String(error);
}

function isTransientRedisError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code = 'code' in error ? error.code : undefined;
  if (
    code === 'ECONNRESET' ||
    code === 'ECONNREFUSED' ||
    code === 'ETIMEDOUT' ||
    code === 'ENOTFOUND' ||
    code === 'READONLY' ||
    code === 'LOADING' ||
    code === 'CLUSTERDOWN' ||
    code === 'TRYAGAIN' ||
    code === 'MASTERDOWN' ||
    code === 'NOREPLICAS'
  ) {
    return true;
  }
  const message = errorMessage(error);
  if (/^(?:CLUSTERDOWN|TRYAGAIN|MASTERDOWN|NOREPLICAS|READONLY|LOADING)\b/i.test(message)) {
    return true;
  }
  return /SocketClosedUnexpectedly|ClientOffline|RootNodesUnavailable|connection|timeout|loading|readonly/i.test(
    message,
  );
}

function serializePayload(payload: unknown): string {
  let serialized: unknown;
  try {
    serialized = JSON.stringify(payload);
  } catch (error) {
    throw new TypeError('Queue: payload должен быть JSON-совместимым', { cause: error });
  }
  if (typeof serialized !== 'string') {
    throw new TypeError('Queue: payload должен быть JSON-совместимым');
  }
  return serialized;
}

function parsePayload(payload: string): unknown {
  try {
    return JSON.parse(payload);
  } catch {
    return payload;
  }
}

/**
 * EVAL возвращает JSON-массив hex-строк: ioredis-mock не конвертирует
 * динамические Lua-таблицы, а hex безопасен для любых байтов payload/name/error.
 */
function parseHexFields(value: unknown): string[] {
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (Array.isArray(parsed)) {
        return parsed.map((field) => Buffer.from(String(field), 'hex').toString('utf8'));
      }
    } catch {
      return [];
    }
    return [];
  }
  if (Array.isArray(value)) return value.map(String);
  return [];
}

function normalizeLimit(limit: number | undefined): number {
  if (limit === undefined) return 50;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
    throw new RangeError('dlqList: limit должен быть целым 1..200');
  }
  return limit;
}

function encodeCursor(failedAt: number, id: string): string {
  return Buffer.from(JSON.stringify({ failedAt, id }), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): { failedAt: number; id: string } {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      failedAt?: unknown;
      id?: unknown;
    };
    if (
      typeof parsed.failedAt !== 'number' ||
      !Number.isSafeInteger(parsed.failedAt) ||
      typeof parsed.id !== 'string'
    ) {
      throw new Error('bad');
    }
    return { failedAt: parsed.failedAt, id: parsed.id };
  } catch {
    throw new RangeError('dlqList: неверный cursor');
  }
}

function deadLetterReason(error: string): string {
  const reason = error.trim();
  if (reason === '' || /^visibility[- ]timeout/i.test(reason)) return 'visibility-timeout';
  return reason;
}

/**
 * Durable at-least-once очередь на Redis.
 *
 * Вся смена состояния — один Lua `EVAL`: claim, ack, nack, release и
 * наблюдение атомарны. Ключи: `ready` (score availableAt), `reserved`
 * (score reservedUntil), `dead` (score failedAt) и два hash-а с данными задач.
 */
export class RedisQueue implements DeadLetterQueuePort {
  readonly deliveryGuarantee = 'at-least-once' as const;
  readonly deadLetterSupport = 'inspectable' as const;

  readonly #client: RedisEvalClient;
  readonly #style: RedisEvalStyle;
  readonly #keys: readonly [string, string, string, string, string];
  readonly #visibilityTimeoutMs: number;
  readonly #maxAttempts: number;
  readonly #pollIntervalMs: number;
  readonly #batchSize: number;
  readonly #drainTimeoutMs: number;
  readonly #failedTtlMs: number;
  readonly #maxPayloadBytes: number | undefined;
  readonly #now: () => number;
  readonly #consumerId = `queue-${String(process.pid)}-${randomUUID()}`;

  #consumer: ConsumerState | undefined;
  #closePromise: Promise<void> | undefined;
  #closing = false;
  #wake: (() => void) | undefined;

  constructor(client: RedisEvalClient, options: RedisQueueOptions = {}) {
    if (typeof client.eval !== 'function') {
      throw new TypeError('RedisQueue: клиент должен поддерживать eval');
    }
    const prefix = options.prefix ?? DEFAULT_PREFIX;
    if (typeof prefix !== 'string' || prefix === '') {
      throw new RangeError('RedisQueue: prefix не должен быть пустым');
    }
    if (prefix.includes('{') || prefix.includes('}')) {
      throw new RangeError('RedisQueue: prefix не должен содержать { или }');
    }
    const queue = options.queue ?? DEFAULT_QUEUE;
    if (typeof queue !== 'string' || queue === '') {
      throw new RangeError('Queue: queue не должен быть пустым');
    }
    if (queue.includes('{') || queue.includes('}')) {
      throw new RangeError('Queue: queue не должен содержать { или }');
    }

    const visibilityTimeoutMs = options.visibilityTimeoutMs ?? DEFAULT_VISIBILITY_TIMEOUT_MS;
    const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    const drainTimeoutMs = options.drainTimeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS;
    const failedTtlMs = options.failedTtlMs ?? DEFAULT_FAILED_TTL_MS;
    const maxPayloadBytes = options.maxPayloadBytes;

    assertPositiveInteger('visibilityTimeoutMs', visibilityTimeoutMs);
    assertPositiveInteger('maxAttempts', maxAttempts);
    assertPositiveInteger('pollIntervalMs', pollIntervalMs);
    assertPositiveInteger('batchSize', batchSize);
    assertNonNegativeInteger('drainTimeoutMs', drainTimeoutMs);
    assertNonNegativeInteger('failedTtlMs', failedTtlMs);
    if (
      maxPayloadBytes !== undefined &&
      (!Number.isSafeInteger(maxPayloadBytes) || maxPayloadBytes < 0)
    ) {
      throw new RangeError('RedisQueue: maxPayloadBytes должен быть неотрицательным целым');
    }

    if (options.now !== undefined && typeof options.now !== 'function') {
      throw new TypeError('Queue: now должен быть функцией');
    }

    this.#client = client;
    this.#style = resolveEvalStyle(client, options.evalStyle);
    this.#visibilityTimeoutMs = visibilityTimeoutMs;
    this.#maxAttempts = maxAttempts;
    this.#pollIntervalMs = pollIntervalMs;
    this.#batchSize = batchSize;
    this.#drainTimeoutMs = drainTimeoutMs;
    this.#failedTtlMs = failedTtlMs;
    this.#maxPayloadBytes = maxPayloadBytes;
    this.#now = options.now ?? (() => Date.now());

    // Один hash-tag на всю очередь: все пять ключей попадают в один слот
    // Redis Cluster, иначе EVAL падает с CROSSSLOT.
    const base = `${prefix}{${queue}}:`;
    this.#keys = [
      `${base}ready`,
      `${base}reserved`,
      `${base}dead`,
      `${base}jobs`,
      `${base}dead-data`,
    ];
  }

  async enqueue(
    name: string,
    payload: unknown,
    options: { delayMs?: number } = {},
  ): Promise<string> {
    if (this.#closing) throw new Error('Queue: очередь закрыта');
    if (typeof name !== 'string' || name === '') {
      throw new RangeError('Queue: name не должен быть пустым');
    }
    const delayMs = options.delayMs ?? 0;
    if (!Number.isSafeInteger(delayMs) || delayMs < 0) {
      throw new RangeError('Queue: delayMs должен быть >= 0');
    }

    const serialized = serializePayload(payload);
    assertQueuePayloadBytes(serialized, this.#maxPayloadBytes);
    const now = this.#clock();
    const id = randomUUID();
    await this.#eval(QUEUE_SCRIPTS.enqueue, [
      id,
      name,
      serialized,
      this.#maxAttempts,
      now + delayMs,
      now,
    ]);
    return id;
  }

  openConsumer(handler: QueueHandler, options: QueueConsumeOptions = {}): Promise<QueueConsumer> {
    if (this.#consumer !== undefined) {
      return Promise.reject(new Error('Queue: у очереди уже есть потребитель'));
    }
    if (this.#closing) return Promise.reject(new Error('Queue: очередь закрыта'));

    const active: ConsumerState = {
      done: Promise.resolve(),
      stopRequested: false,
    };
    this.#consumer = active;
    active.done = this.#run(handler, options, active).finally(() => {
      if (this.#consumer === active) this.#consumer = undefined;
    });

    return Promise.resolve({
      done: active.done,
      stop: async () => {
        if (!active.stopRequested) {
          active.stopRequested = true;
          this.#wake?.();
        }
        await active.done;
      },
    });
  }

  async consume(handler: QueueHandler, options: QueueConsumeOptions = {}): Promise<void> {
    const consumer = await this.openConsumer(handler, options);
    return consumer.done;
  }

  async stats(): Promise<RedisQueueStats> {
    if (this.#closing) throw new Error('Queue: очередь закрыта');
    await this.#cleanupDead();
    const result = await this.#eval(QUEUE_SCRIPTS.stats, []);
    const values = Array.isArray(result) ? result.map(Number) : [];
    return {
      queued: values[0] ?? 0,
      reserved: values[1] ?? 0,
      dead: values[2] ?? 0,
    };
  }

  async dlqList(options: DeadLetterListOptions = {}): Promise<DeadLetterPage> {
    if (this.#closing) throw new Error('Queue: очередь закрыта');
    await this.#cleanupDead();

    const limit = normalizeLimit(options.limit);
    const cursor = options.cursor === undefined ? null : decodeCursor(options.cursor);
    const result = await this.#eval(QUEUE_SCRIPTS.dlqList, [
      limit,
      cursor?.failedAt ?? '',
      cursor?.id ?? '',
    ]);
    const flat = parseHexFields(result);
    const entries: DeadLetter[] = [];
    for (let index = 0; index + 5 < flat.length; index += 6) {
      entries.push({
        id: String(flat[index]),
        name: String(flat[index + 1]),
        payload: parsePayload(String(flat[index + 2])),
        attempts: Number(flat[index + 3]),
        reason: deadLetterReason(String(flat[index + 4])),
        failedAt: Number(flat[index + 5]),
      });
    }

    const hasMore = entries.length > limit;
    const page = hasMore ? entries.slice(0, limit) : entries;
    const last = page[page.length - 1];
    return hasMore && last !== undefined
      ? { entries: page, nextCursor: encodeCursor(last.failedAt, last.id) }
      : { entries: page };
  }

  async dlqRequeue(id: string): Promise<{ taskId: string }> {
    if (this.#closing) throw new Error('Queue: очередь закрыта');
    const result = await this.#eval(QUEUE_SCRIPTS.dlqGet, [id]);
    if (
      !Array.isArray(result) ||
      result.length < 2 ||
      result[0] === null ||
      result[0] === undefined
    ) {
      throw new DlqNotFoundError(id);
    }

    const name = String(result[0]);
    const payload = String(result[1]);
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      throw new CannotRequeueError(id);
    }
    const taskId = await this.enqueue(name, parsed);
    return { taskId };
  }

  close(): Promise<void> {
    if (this.#closePromise !== undefined) return this.#closePromise;
    this.#closing = true;
    this.#wake?.();
    this.#closePromise = this.#doClose();
    return this.#closePromise;
  }

  async #doClose(): Promise<void> {
    const consumer = this.#consumer?.done;
    if (consumer === undefined) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => {
        resolve(false);
      }, this.#drainTimeoutMs);
      timer.unref();
    });
    const drained = await Promise.race([
      consumer.then(
        () => true,
        () => true,
      ),
      timeout,
    ]);
    if (timer !== undefined) clearTimeout(timer);

    if (!drained) await this.#releaseReserved();
  }

  async #run(
    handler: QueueHandler,
    options: QueueConsumeOptions,
    state: ConsumerState,
  ): Promise<void> {
    while (!this.#closing && !state.stopRequested) {
      let jobs: readonly ClaimedJob[];
      try {
        jobs = await this.#claim();
      } catch (error) {
        if (isTransientRedisError(error)) {
          await this.#sleep(this.#pollIntervalMs);
          continue;
        }
        throw error;
      }

      if (jobs.length === 0) {
        await this.#sleep(this.#pollIntervalMs);
        continue;
      }

      await Promise.all(jobs.map((job) => this.#process(job, handler, options)));
    }
  }

  async #process(
    job: ClaimedJob,
    handler: QueueHandler,
    options: QueueConsumeOptions,
  ): Promise<void> {
    let task: QueueTask;
    try {
      task = {
        id: job.id,
        name: job.name,
        payload: JSON.parse(job.payload) as unknown,
        attempts: job.attempts,
      };
    } catch (error) {
      const failed: QueueTask = {
        id: job.id,
        name: job.name,
        payload: job.payload,
        attempts: job.attempts,
      };
      await this.#nack(job.id, error, options, failed);
      this.#reportError(options, error, failed);
      return;
    }

    try {
      await handler(task);
    } catch (error) {
      await this.#nack(job.id, error, options, task);
      this.#reportError(options, error, task);
      return;
    }

    await this.#ack(job.id, options, task);
  }

  async #ack(id: string, options: QueueConsumeOptions, task: QueueTask): Promise<void> {
    try {
      await this.#eval(QUEUE_SCRIPTS.ack, [id, this.#consumerId]);
    } catch (error) {
      this.#reportError(options, new QueueAckError('ack', id, error), task);
    }
  }

  async #nack(
    id: string,
    error: unknown,
    options: QueueConsumeOptions,
    task: QueueTask,
  ): Promise<void> {
    try {
      await this.#eval(QUEUE_SCRIPTS.nack, [
        id,
        this.#consumerId,
        this.#clock(),
        errorMessage(error),
      ]);
    } catch (failure) {
      this.#reportError(options, new QueueAckError('nack', id, failure), task);
    }
  }

  async #claim(): Promise<readonly ClaimedJob[]> {
    const now = this.#clock();
    const result = await this.#eval(QUEUE_SCRIPTS.claim, [
      now,
      this.#visibilityTimeoutMs,
      this.#batchSize,
      this.#consumerId,
      now - this.#failedTtlMs,
    ]);
    const flat = parseHexFields(result);
    const jobs: ClaimedJob[] = [];
    for (let index = 0; index + 3 < flat.length; index += 4) {
      jobs.push({
        id: String(flat[index]),
        name: String(flat[index + 1]),
        payload: String(flat[index + 2]),
        attempts: Number(flat[index + 3]),
      });
    }
    return jobs;
  }

  async #releaseReserved(): Promise<void> {
    try {
      await this.#eval(QUEUE_SCRIPTS.release, [this.#consumerId, this.#clock()]);
    } catch {
      // Задачи вернутся по visibility timeout.
    }
  }

  async #cleanupDead(): Promise<void> {
    await this.#eval(QUEUE_SCRIPTS.cleanupDead, [this.#clock() - this.#failedTtlMs]);
  }

  #reportError(options: QueueConsumeOptions, error: unknown, task: QueueTask): void {
    try {
      options.onError?.(error, task);
    } catch {
      // Ошибка колбэка не должна валить воркер.
    }
  }

  #clock(): number {
    const now = this.#now();
    if (!Number.isSafeInteger(now)) {
      throw new RangeError('RedisQueue: now() должен возвращать целые миллисекунды');
    }
    return now;
  }

  #eval(script: QueueScript, args: readonly (string | number)[]): Promise<unknown> {
    return runEvalScript(this.#client, script.lua, this.#keys, args, this.#style);
  }

  #sleep(ms: number): Promise<void> {
    return new Promise((resolveSleep) => {
      const timer = setTimeout(() => {
        this.#wake = undefined;
        resolveSleep();
      }, ms);

      this.#wake = () => {
        clearTimeout(timer);
        this.#wake = undefined;
        resolveSleep();
      };
    });
  }
}

export function createRedisQueue(
  client: RedisEvalClient,
  options: RedisQueueOptions = {},
): RedisQueue {
  return new RedisQueue(client, options);
}

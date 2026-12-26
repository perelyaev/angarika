import type { StoragePort, StorageSetOptions } from '@angarika/db';
import {
  resolveEvalStyle,
  runEvalScript,
  type RedisEvalClient,
  type RedisEvalStyle,
} from './client.js';

const DEFAULT_PREFIX = 'angarika:storage:';

interface StorageScript {
  readonly name: string;
  readonly lua: string;
  readonly numberOfKeys: number;
}

export const STORAGE_SCRIPTS = {
  get: {
    name: 'get',
    numberOfKeys: 1,
    lua: `return redis.call('GET', KEYS[1])`,
  },
  set: {
    name: 'set',
    numberOfKeys: 1,
    lua: `
if ARGV[2] == '' then
  redis.call('SET', KEYS[1], ARGV[1])
else
  redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
end
return 1
`,
  },
  delete: {
    name: 'delete',
    numberOfKeys: 1,
    lua: `return redis.call('DEL', KEYS[1])`,
  },
  has: {
    name: 'has',
    numberOfKeys: 1,
    lua: `return redis.call('EXISTS', KEYS[1])`,
  },
  keys: {
    name: 'keys',
    numberOfKeys: 0,
    lua: `
local all = redis.call('KEYS', ARGV[1])
local base = ARGV[2]
local out = {}
local function hex(s)
  return (string.gsub(tostring(s), '.', function(c)
    return string.format('%02x', string.byte(c))
  end))
end
table.sort(all)
for _, key in ipairs(all) do
  if redis.call('EXISTS', key) == 1 then
    local suffix = string.sub(key, string.len(base) + 1)
    table.insert(out, '"'..hex(suffix)..'"')
  end
end
return '['..table.concat(out, ',')..']'
`,
  },
  clear: {
    name: 'clear',
    numberOfKeys: 0,
    lua: `
local all = redis.call('KEYS', ARGV[1])
local removed = 0
for _, key in ipairs(all) do
  removed = removed + redis.call('UNLINK', key)
end
return removed
`,
  },
} as const satisfies Record<string, StorageScript>;

export interface RedisStorageOptions {
  /** Префикс всех ключей; по умолчанию `angarika:storage:`. */
  prefix?: string;
  /** Форма EVAL; по умолчанию определяется по клиенту. */
  evalStyle?: RedisEvalStyle;
}

function escapeGlob(value: string): string {
  return value.replace(/[\\*?[\]]/g, '\\$&');
}

function parseHexArray(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.map((field) => Buffer.from(String(field), 'hex').toString('utf8'));
  } catch {
    return [];
  }
}

/**
 * `StoragePort` на Redis: JSON-значения, TTL через `PX`, `keys`/`clear` через
 * `KEYS` с сортировкой по байтам UTF-8. Адаптер рассчитан на один Redis
 * (не Cluster): произвольные ключи KV нельзя свести к одному hash-tag.
 */
export class RedisStorage implements StoragePort {
  readonly #client: RedisEvalClient;
  readonly #style: RedisEvalStyle;
  readonly #prefix: string;

  constructor(client: RedisEvalClient, options: RedisStorageOptions = {}) {
    if (typeof client.eval !== 'function') {
      throw new TypeError('RedisStorage: клиент должен поддерживать eval');
    }
    const prefix = options.prefix ?? DEFAULT_PREFIX;
    if (typeof prefix !== 'string' || prefix === '') {
      throw new RangeError('RedisStorage: prefix не должен быть пустым');
    }
    this.#client = client;
    this.#style = resolveEvalStyle(client, options.evalStyle);
    this.#prefix = prefix;
  }

  async get<T = unknown>(key: string): Promise<T | undefined> {
    const value = await this.#eval(STORAGE_SCRIPTS.get, [this.#key(key)], []);
    if (value === null || value === undefined || value === false) return undefined;
    if (typeof value !== 'string') {
      throw new TypeError('RedisStorage: GET вернул не строку');
    }
    return JSON.parse(value) as T;
  }

  set(key: string, value: unknown, options: StorageSetOptions = {}): Promise<void> {
    const ttlMs = options.ttlMs;
    if (ttlMs !== undefined && (!Number.isFinite(ttlMs) || ttlMs <= 0)) {
      throw new RangeError('Storage: ttlMs должен быть положительным числом');
    }
    const ttl = ttlMs === undefined ? '' : String(Math.ceil(ttlMs));
    if (ttl !== '' && !Number.isSafeInteger(Number(ttl))) {
      throw new RangeError('Storage: ttlMs слишком велик для Redis PX');
    }

    let serialized: unknown;
    try {
      serialized = JSON.stringify(value);
    } catch (error) {
      throw new TypeError('RedisStorage: значение должно быть JSON-совместимым', { cause: error });
    }
    if (typeof serialized !== 'string') {
      throw new TypeError('RedisStorage: значение должно быть JSON-совместимым');
    }

    return this.#eval(STORAGE_SCRIPTS.set, [this.#key(key)], [serialized, ttl]).then(
      () => undefined,
    );
  }

  async delete(key: string): Promise<boolean> {
    const removed = await this.#eval(STORAGE_SCRIPTS.delete, [this.#key(key)], []);
    return Number(removed) > 0;
  }

  async has(key: string): Promise<boolean> {
    const exists = await this.#eval(STORAGE_SCRIPTS.has, [this.#key(key)], []);
    return Number(exists) > 0;
  }

  async keys(prefix = ''): Promise<readonly string[]> {
    const pattern = `${escapeGlob(this.#prefix)}${escapeGlob(prefix)}*`;
    const raw = await this.#eval(STORAGE_SCRIPTS.keys, [], [pattern, this.#prefix]);
    return parseHexArray(raw);
  }

  async clear(prefix = ''): Promise<void> {
    const pattern = `${escapeGlob(this.#prefix)}${escapeGlob(prefix)}*`;
    await this.#eval(STORAGE_SCRIPTS.clear, [], [pattern]);
  }

  #key(key: string): string {
    return `${this.#prefix}${key}`;
  }

  #eval(
    script: StorageScript,
    keys: readonly string[],
    args: readonly (string | number)[],
  ): Promise<unknown> {
    return runEvalScript(this.#client, script.lua, keys, args, this.#style);
  }
}

export function createRedisStorage(
  client: RedisEvalClient,
  options: RedisStorageOptions = {},
): RedisStorage {
  return new RedisStorage(client, options);
}

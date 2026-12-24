import type {
  SettingDefinition,
  SettingsInputKind,
  SettingsIssue,
  SettingsSchema,
} from './types.js';

const INPUT_KINDS: readonly SettingsInputKind[] = ['text', 'textarea', 'number', 'boolean', 'json'];
const SAFE_KEY = /^[a-z][A-Za-z0-9_-]*$/u;

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value) as object | null;
  return prototype === Object.prototype || prototype === null;
}

export function validateDefinition(definition: unknown): void {
  if (!isPlainRecord(definition)) {
    throw new TypeError('defineSettings: описание настройки должно быть объектом');
  }
  if (!('default' in definition)) {
    throw new TypeError('defineSettings: у настройки отсутствует default');
  }
  const schema: unknown = definition.schema;
  const standard: unknown =
    typeof schema === 'object' && schema !== null
      ? (schema as { readonly '~standard'?: unknown })['~standard']
      : undefined;
  if (
    typeof standard !== 'object' ||
    standard === null ||
    (standard as { readonly version?: unknown }).version !== 1 ||
    typeof (standard as { readonly validate?: unknown }).validate !== 'function'
  ) {
    throw new TypeError('defineSettings: schema должна соответствовать Standard Schema V1');
  }
  const label: unknown = definition.label;
  if (label !== undefined && (typeof label !== 'string' || label.trim() === '')) {
    throw new TypeError('defineSettings: label должен быть непустой строкой');
  }
  const description: unknown = definition.description;
  if (description !== undefined && (typeof description !== 'string' || description.trim() === '')) {
    throw new TypeError('defineSettings: description должен быть непустой строкой');
  }
  const kind: unknown = definition.kind;
  if (
    kind !== undefined &&
    (typeof kind !== 'string' || !INPUT_KINDS.includes(kind as SettingsInputKind))
  ) {
    throw new TypeError('defineSettings: неизвестный kind настройки');
  }
  const required: unknown = definition.required;
  if (required !== undefined && typeof required !== 'boolean') {
    throw new TypeError('defineSettings: required должен быть boolean');
  }

  const defaultValue: unknown = definition.default;
  const inferred = inferKind(defaultValue);
  if (
    kind !== undefined &&
    kind !== 'json' &&
    kind !== inferred &&
    !(kind === 'textarea' && inferred === 'text')
  ) {
    throw new TypeError('defineSettings: kind не соответствует типу default');
  }
  if (inferred === 'json' && !isJsonValue(defaultValue)) {
    throw new TypeError('defineSettings: default должен быть JSON-совместимым');
  }
}

export function validateKey(key: string): void {
  if (!SAFE_KEY.test(key)) {
    throw new TypeError(
      'defineSettings: ключ должен начинаться с латинской буквы и содержать только буквы, цифры, _ и -',
    );
  }
}

function inferKind(value: unknown): SettingsInputKind {
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'string') return 'text';
  return 'json';
}

export function resolveKind(definition: SettingDefinition): SettingsInputKind {
  return definition.kind ?? inferKind(definition.default);
}

/** Стандартный путь ошибки к строковому/числовому сегменту провода. */
function pathSegment(segment: unknown): string | number | undefined {
  if (typeof segment === 'string' || typeof segment === 'number') return segment;
  if (typeof segment === 'object' && segment !== null && 'key' in segment) {
    const key = (segment as { readonly key?: unknown }).key;
    if (typeof key === 'string' || typeof key === 'number') return key;
  }
  return undefined;
}

export async function validateWithSchema<T>(
  schema: SettingsSchema<T>,
  value: unknown,
): Promise<
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly issues: readonly SettingsIssue[] }
> {
  let result;
  try {
    result = await schema['~standard'].validate(value);
  } catch {
    return {
      ok: false,
      issues: [{ path: [], message: 'Схема не смогла проверить значение' }],
    };
  }

  if ('issues' in result) {
    return {
      ok: false,
      issues: result.issues.map((issue) => ({
        path: (issue.path ?? []).flatMap((segment) => {
          const resolved = pathSegment(segment);
          return resolved === undefined ? [] : [resolved];
        }),
        message: issue.message,
      })),
    };
  }

  return { ok: true, value: result.value };
}

/**
 * JSON-совместимость проверяем до записи: иначе SQLite молча потеряет
 * функции, Date, undefined или превратит NaN в null.
 */
export function isJsonValue(value: unknown, seen = new Set<object>()): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) {
    if (seen.has(value)) return false;
    seen.add(value);
    try {
      return value.every((item) => isJsonValue(item, seen));
    } finally {
      seen.delete(value);
    }
  }
  if (isPlainRecord(value)) {
    if (seen.has(value)) return false;
    seen.add(value);
    try {
      return Object.values(value).every((item) => isJsonValue(item, seen));
    } finally {
      seen.delete(value);
    }
  }
  return false;
}

export function jsonIssues(
  value: unknown,
  path: readonly (string | number)[] = [],
  seen = new Set<object>(),
): SettingsIssue[] {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return [];
  if (typeof value === 'number') {
    return Number.isFinite(value)
      ? []
      : [{ path: [...path], message: 'Число должно быть конечным' }];
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) return [{ path: [...path], message: 'Циклические значения недопустимы' }];
    seen.add(value);
    try {
      return value.flatMap((item, index) => jsonIssues(item, [...path, index], seen));
    } finally {
      seen.delete(value);
    }
  }
  if (isPlainRecord(value)) {
    if (seen.has(value)) return [{ path: [...path], message: 'Циклические значения недопустимы' }];
    seen.add(value);
    try {
      return Object.entries(value).flatMap(([key, item]) => jsonIssues(item, [...path, key], seen));
    } finally {
      seen.delete(value);
    }
  }
  return [{ path: [...path], message: 'Значение должно быть JSON-совместимым' }];
}

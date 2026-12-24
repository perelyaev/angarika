import type {
  AdminCommandDefinition,
  AdminCommandInfo,
  AdminResourceDefinition,
  AdminResourceField,
  AdminResourceFilter,
  AdminSchema,
} from './types.js';

const COMMAND_ID = /^[a-z][A-Za-z0-9]*(?:\.[a-z][A-Za-z0-9_]*)+$/u;

/**
 * Объявляет команду Admin API: типизированный вход, capability, доменный вызов.
 * Это единственный способ добавить мутацию; произвольного SQL или вызова метода нет.
 */
export function defineAdminCommand<Input = undefined, Output = unknown>(
  definition: AdminCommandDefinition<Input, Output>,
): AdminCommandDefinition<Input, Output> {
  if (!COMMAND_ID.test(definition.id)) {
    throw new TypeError(
      'defineAdminCommand: id должен состоять из сегментов через точку, например settings.update',
    );
  }
  if (definition.title.trim() === '') {
    throw new TypeError('defineAdminCommand: title должен быть непустой строкой');
  }
  if (definition.capability?.trim() === '') {
    throw new TypeError('defineAdminCommand: capability должен быть непустой строкой');
  }
  if (typeof definition.run !== 'function') {
    throw new TypeError('defineAdminCommand: run должен быть функцией');
  }
  if (definition.input !== undefined) assertAdminSchema(definition.input);
  return definition;
}

export function assertAdminSchema(schema: AdminSchema<unknown>): void {
  const standard: unknown = (schema as { readonly '~standard'?: unknown })['~standard'];
  if (
    typeof standard !== 'object' ||
    standard === null ||
    (standard as { readonly version?: unknown }).version !== 1 ||
    typeof (standard as { readonly validate?: unknown }).validate !== 'function'
  ) {
    throw new TypeError('Admin API: схема должна соответствовать Standard Schema V1');
  }
}

export function describeAdminCommand(
  definition: AdminCommandDefinition<unknown>,
): AdminCommandInfo {
  const info: {
    id: string;
    title: string;
    description?: string;
    capability?: string;
    mutates: boolean;
    danger: boolean;
  } = {
    id: definition.id,
    title: definition.title,
    mutates: definition.mutates !== false,
    danger: definition.danger === true,
  };
  if (definition.description !== undefined) info.description = definition.description;
  if (definition.capability !== undefined) info.capability = definition.capability;
  return info;
}

const RESOURCE_ID = /^[a-z][a-z0-9_-]*$/u;
const FIELD_TYPES = new Set(['text', 'code', 'datetime', 'badge', 'boolean', 'number', 'json']);
const BADGE_TONES = new Set(['default', 'secondary', 'outline', 'success', 'warning', 'danger']);

/** Объявляет read-only ресурс с декларативными полями и фильтрами. */
export function defineAdminResource<Query = unknown, Item = unknown>(
  definition: AdminResourceDefinition<Query, Item>,
): AdminResourceDefinition<Query, Item> {
  if (!RESOURCE_ID.test(definition.id)) {
    throw new TypeError('defineAdminResource: id должен быть lowerCamel/kebab-идентификатором');
  }
  if (definition.title.trim() === '') {
    throw new TypeError('defineAdminResource: title должен быть непустой строкой');
  }
  if (definition.readCapability.trim() === '') {
    throw new TypeError('defineAdminResource: readCapability должен быть непустой строкой');
  }
  validateResourceFields(definition.fields);
  validateResourceFilters(definition.filters ?? []);
  assertAdminSchema(definition.list.input);
  if (typeof definition.list.run !== 'function') {
    throw new TypeError('defineAdminResource: list.run должен быть функцией');
  }
  return definition;
}

export function validateResourceFields(fields: readonly AdminResourceField[]): void {
  if (fields.length === 0) {
    throw new TypeError('AdminResource: нужна хотя бы одна колонка fields');
  }
  const names = new Set<string>();
  for (const field of fields) {
    if (field.name.trim() === '' || field.label.trim() === '') {
      throw new TypeError('AdminResource: field.name и field.label должны быть непустыми');
    }
    if (names.has(field.name)) {
      throw new TypeError(`AdminResource: поле ${field.name} повторяется`);
    }
    names.add(field.name);
    if (!FIELD_TYPES.has(field.type)) {
      throw new TypeError(`AdminResource: неизвестный тип поля ${field.type}`);
    }
    for (const tone of Object.values(field.tones ?? {})) {
      if (!BADGE_TONES.has(tone)) {
        throw new TypeError(`AdminResource: неизвестный тон badge ${tone}`);
      }
    }
  }
}

export function validateResourceFilters(filters: readonly AdminResourceFilter[]): void {
  const names = new Set<string>();
  for (const filter of filters) {
    if (filter.name.trim() === '' || filter.label.trim() === '') {
      throw new TypeError('AdminResource: filter.name и filter.label должны быть непустыми');
    }
    if (names.has(filter.name)) {
      throw new TypeError(`AdminResource: фильтр ${filter.name} повторяется`);
    }
    names.add(filter.name);
    const type: string = filter.type;
    if (type !== 'text' && type !== 'select') {
      throw new TypeError(`AdminResource: неизвестный тип фильтра ${type}`);
    }
    if (type === 'select') {
      if (filter.options === undefined || filter.options.length === 0) {
        throw new TypeError(`AdminResource: select-фильтр ${filter.name} без options`);
      }
      const values = new Set<string>();
      for (const option of filter.options) {
        if (option.value.trim() === '' || option.label.trim() === '') {
          throw new TypeError(`AdminResource: пустой option в фильтре ${filter.name}`);
        }
        if (values.has(option.value)) {
          throw new TypeError(
            `AdminResource: option ${option.value} повторяется в фильтре ${filter.name}`,
          );
        }
        values.add(option.value);
      }
    }
  }
}

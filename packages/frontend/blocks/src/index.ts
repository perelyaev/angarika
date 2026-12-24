export const BLOCKS_CONTRACT_VERSION = 1 as const;

export interface BlockSchemaIssue {
  readonly message: string;
  readonly path?: readonly (PropertyKey | { readonly key: PropertyKey })[] | undefined;
}

export type BlockSchemaResult<T> =
  { readonly value: T } | { readonly issues: readonly BlockSchemaIssue[] };

export interface BlockSchema<T> {
  readonly '~standard': {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (value: unknown) => BlockSchemaResult<T> | Promise<BlockSchemaResult<T>>;
  };
}

export type BlockFieldKind = 'text' | 'textarea' | 'number' | 'boolean' | 'select' | 'media';

export interface BlockFieldOption {
  readonly value: string;
  readonly label: string;
}

/** Метаданные для редактора секций; валидация всё равно идёт через schema. */
export interface BlockFieldDescriptor {
  readonly name: string;
  readonly label: string;
  readonly kind: BlockFieldKind;
  readonly description?: string;
  readonly required?: boolean;
  readonly maxLength?: number;
  readonly options?: readonly BlockFieldOption[];
}

export interface BlockDefinition<Props = Record<string, unknown>> {
  readonly type: string;
  readonly title: string;
  readonly description?: string;
  readonly schema: BlockSchema<Props>;
  readonly fields?: readonly BlockFieldDescriptor[];
  readonly defaultProps?: Props;
}

export interface BlockNode {
  readonly id: string;
  readonly type: string;
  readonly props: Readonly<Record<string, unknown>>;
  readonly children?: readonly BlockNode[];
  readonly slots?: Readonly<Record<string, readonly BlockNode[]>>;
}

export interface PageDocument {
  readonly contractVersion: 1;
  readonly revision: number;
  readonly root: BlockNode;
}

export interface BlockLimits {
  readonly maxDepth: number;
  readonly maxNodes: number;
  readonly maxPropsBytes: number;
  readonly maxStringLength: number;
  readonly maxArrayLength: number;
}

export const DEFAULT_BLOCK_LIMITS: BlockLimits = Object.freeze({
  maxDepth: 16,
  maxNodes: 200,
  maxPropsBytes: 64 * 1024,
  maxStringLength: 10_000,
  maxArrayLength: 100,
});

export interface BlockIssue {
  readonly path: readonly (string | number)[];
  readonly message: string;
  readonly nodeId?: string;
}

export interface BlockValidationOptions {
  readonly limits?: Partial<BlockLimits>;
}

export type BlockValidationResult =
  | { readonly ok: true; readonly value: PageDocument }
  | { readonly ok: false; readonly issues: readonly BlockIssue[] };

const TYPE_PATTERN = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/u;
const NODE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const FIELD_KINDS = new Set(['text', 'textarea', 'number', 'boolean', 'select', 'media']);

/** Объявляет тип блока: метаданные, Standard Schema props и подсказки редактору. */
export function defineBlock<Props = Record<string, unknown>>(
  definition: BlockDefinition<Props>,
): BlockDefinition<Props> {
  if (!TYPE_PATTERN.test(definition.type)) {
    throw new TypeError('defineBlock: type должен быть вида section.hero');
  }
  if (definition.title.trim() === '') {
    throw new TypeError('defineBlock: title должен быть непустой строкой');
  }
  assertBlockSchema(definition.schema);
  validateBlockFields(definition.fields ?? []);
  if (definition.defaultProps !== undefined && !isPlainRecord(definition.defaultProps)) {
    throw new TypeError('defineBlock: defaultProps должен быть объектом');
  }
  return definition;
}

export function assertBlockSchema(schema: BlockSchema<unknown>): void {
  const standard: unknown = (schema as { readonly '~standard'?: unknown })['~standard'];
  if (
    typeof standard !== 'object' ||
    standard === null ||
    (standard as { readonly version?: unknown }).version !== 1 ||
    typeof (standard as { readonly validate?: unknown }).validate !== 'function'
  ) {
    throw new TypeError('blocks: schema должна соответствовать Standard Schema V1');
  }
}

export function validateBlockFields(fields: readonly BlockFieldDescriptor[]): void {
  const names = new Set<string>();
  for (const field of fields) {
    if (field.name.trim() === '' || field.label.trim() === '') {
      throw new TypeError('blocks: field.name и field.label должны быть непустыми');
    }
    if (names.has(field.name)) {
      throw new TypeError(`blocks: поле ${field.name} повторяется`);
    }
    names.add(field.name);
    const kind: string = field.kind;
    if (!FIELD_KINDS.has(kind)) {
      throw new TypeError(`blocks: неизвестный тип поля ${kind}`);
    }
    if (
      field.maxLength !== undefined &&
      (!Number.isInteger(field.maxLength) || field.maxLength <= 0)
    ) {
      throw new TypeError(`blocks: maxLength поля ${field.name} должен быть положительным целым`);
    }
    if (field.kind === 'select') {
      if (field.options === undefined || field.options.length === 0) {
        throw new TypeError(`blocks: select-поле ${field.name} без options`);
      }
      const values = new Set<string>();
      for (const option of field.options) {
        if (option.value.trim() === '' || option.label.trim() === '') {
          throw new TypeError(`blocks: пустой option в поле ${field.name}`);
        }
        if (values.has(option.value)) {
          throw new TypeError(`blocks: option ${option.value} повторяется в поле ${field.name}`);
        }
        values.add(option.value);
      }
    }
  }
}

/** Реестр типов блоков: единственный источник допустимых type для страницы. */
export class BlockRegistry {
  readonly #definitions = new Map<string, BlockDefinition<unknown>>();

  constructor(definitions: readonly BlockDefinition<unknown>[] = []) {
    for (const definition of definitions) this.register(definition);
  }

  register<Props>(definition: BlockDefinition<Props>): this {
    defineBlock(definition);
    if (this.#definitions.has(definition.type)) {
      throw new TypeError(`blocks: тип ${definition.type} уже зарегистрирован`);
    }
    this.#definitions.set(definition.type, definition);
    return this;
  }

  get(type: string): BlockDefinition<unknown> | undefined {
    return this.#definitions.get(type);
  }

  has(type: string): boolean {
    return this.#definitions.has(type);
  }

  types(): readonly string[] {
    return [...this.#definitions.keys()];
  }

  list(): readonly BlockDefinition<unknown>[] {
    return [...this.#definitions.values()];
  }
}

export function createBlockRegistry(
  definitions: readonly BlockDefinition<unknown>[] = [],
): BlockRegistry {
  return new BlockRegistry(definitions);
}

/**
 * Проверяет PageDocument и возвращает нормализованные props из схем блоков.
 * Ошибки собраны с путём до узла/поля; исключения наружу не выпускаются.
 */
export async function validatePageDocument(
  input: unknown,
  registry: BlockRegistry,
  options: BlockValidationOptions = {},
): Promise<BlockValidationResult> {
  const limits = resolveLimits(options.limits);
  const issues: BlockIssue[] = [];
  if (!isPlainRecord(input)) {
    return { ok: false, issues: [{ path: [], message: 'PageDocument должен быть объектом' }] };
  }
  if (input.contractVersion !== BLOCKS_CONTRACT_VERSION) {
    issues.push({
      path: ['contractVersion'],
      message: `Поддерживается contractVersion ${String(BLOCKS_CONTRACT_VERSION)}`,
    });
  }
  const revision = input.revision;
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
    issues.push({
      path: ['revision'],
      message: 'revision должен быть неотрицательным целым',
    });
  }

  const seenIds = new Map<string, readonly (string | number)[]>();
  let nodeCount = 0;

  async function validateNode(
    raw: unknown,
    path: readonly (string | number)[],
    depth: number,
  ): Promise<BlockNode | undefined> {
    if (!isPlainRecord(raw)) {
      issues.push({ path: [...path], message: 'Ожидается объект блока' });
      return undefined;
    }
    const rawId = raw.id;
    const nodeId = typeof rawId === 'string' ? rawId : undefined;
    if (depth > limits.maxDepth) {
      issues.push({
        path: [...path],
        message: `Глубина блоков превышает ${String(limits.maxDepth)}`,
        ...(nodeId === undefined ? {} : { nodeId }),
      });
      return undefined;
    }
    nodeCount += 1;
    if (nodeCount > limits.maxNodes) {
      if (nodeCount === limits.maxNodes + 1) {
        issues.push({
          path: [...path],
          message: `Количество блоков превышает ${String(limits.maxNodes)}`,
          ...(nodeId === undefined ? {} : { nodeId }),
        });
      }
      return undefined;
    }

    let validId: string | undefined;
    if (
      typeof rawId !== 'string' ||
      rawId.length === 0 ||
      rawId.length > 100 ||
      !NODE_ID_PATTERN.test(rawId)
    ) {
      issues.push({
        path: [...path, 'id'],
        message: 'id блока должен быть строкой из латинских букв, цифр, ., _, -',
      });
    } else {
      const previous = seenIds.get(rawId);
      if (previous !== undefined) {
        issues.push({
          path: [...path, 'id'],
          message: `id блока ${rawId} уже используется`,
          nodeId: rawId,
        });
      } else {
        seenIds.set(rawId, path);
        validId = rawId;
      }
    }

    const rawType = raw.type;
    let type: string | undefined;
    if (typeof rawType !== 'string' || rawType.trim() === '') {
      issues.push({
        path: [...path, 'type'],
        message: 'type блока должен быть непустой строкой',
        ...(nodeId === undefined ? {} : { nodeId }),
      });
    } else {
      type = rawType;
    }
    const definition = type === undefined ? undefined : registry.get(type);
    if (type !== undefined && definition === undefined) {
      issues.push({
        path: [...path, 'type'],
        message: `Неизвестный тип блока ${type}`,
        ...(nodeId === undefined ? {} : { nodeId }),
      });
    }

    let normalizedProps: Record<string, unknown> | undefined;
    const rawProps = raw.props;
    if (!isPlainRecord(rawProps)) {
      issues.push({
        path: [...path, 'props'],
        message: 'props блока должен быть объектом',
        ...(nodeId === undefined ? {} : { nodeId }),
      });
    } else {
      const before = issues.length;
      checkJsonValue(rawProps, [...path, 'props'], limits, issues, new Set<object>(), nodeId);
      if (
        issues.length === before &&
        definition !== undefined &&
        JSON.stringify(rawProps).length > limits.maxPropsBytes
      ) {
        issues.push({
          path: [...path, 'props'],
          message: `props больше ${String(limits.maxPropsBytes)} байт`,
          ...(nodeId === undefined ? {} : { nodeId }),
        });
      }
      if (issues.length === before && definition !== undefined) {
        let result;
        try {
          result = await definition.schema['~standard'].validate(rawProps);
        } catch {
          issues.push({
            path: [...path, 'props'],
            message: 'Схема блока не смогла проверить props',
            ...(nodeId === undefined ? {} : { nodeId }),
          });
          result = undefined;
        }
        if (result !== undefined) {
          if ('issues' in result) {
            for (const issue of result.issues) {
              issues.push({
                path: [...path, 'props', ...schemaPath(issue.path)],
                message: issue.message,
                ...(nodeId === undefined ? {} : { nodeId }),
              });
            }
          } else if (!isPlainRecord(result.value)) {
            issues.push({
              path: [...path, 'props'],
              message: 'Схема блока должна вернуть объект props',
              ...(nodeId === undefined ? {} : { nodeId }),
            });
          } else {
            const outputBefore = issues.length;
            checkJsonValue(
              result.value,
              [...path, 'props'],
              limits,
              issues,
              new Set<object>(),
              nodeId,
            );
            if (
              issues.length === outputBefore &&
              JSON.stringify(result.value).length > limits.maxPropsBytes
            ) {
              issues.push({
                path: [...path, 'props'],
                message: `props больше ${String(limits.maxPropsBytes)} байт`,
                ...(nodeId === undefined ? {} : { nodeId }),
              });
            }
            if (issues.length === outputBefore) normalizedProps = { ...result.value };
          }
        }
      }
    }

    let children: BlockNode[] | undefined;
    if (raw.children !== undefined) {
      if (!Array.isArray(raw.children)) {
        issues.push({
          path: [...path, 'children'],
          message: 'children должно быть массивом блоков',
          ...(nodeId === undefined ? {} : { nodeId }),
        });
      } else {
        children = [];
        for (let index = 0; index < raw.children.length; index += 1) {
          const child = await validateNode(
            raw.children[index],
            [...path, 'children', index],
            depth + 1,
          );
          if (child !== undefined) children.push(child);
        }
      }
    }

    let slots: Record<string, BlockNode[]> | undefined;
    if (raw.slots !== undefined) {
      if (!isPlainRecord(raw.slots)) {
        issues.push({
          path: [...path, 'slots'],
          message: 'slots должно быть объектом массивов блоков',
          ...(nodeId === undefined ? {} : { nodeId }),
        });
      } else {
        slots = {};
        for (const [slotName, rawSlot] of Object.entries(raw.slots)) {
          if (slotName.trim() === '' || !Array.isArray(rawSlot)) {
            issues.push({
              path: [...path, 'slots', slotName],
              message: 'slot должен быть непустым именем и массивом блоков',
              ...(nodeId === undefined ? {} : { nodeId }),
            });
            continue;
          }
          const slotNodes: BlockNode[] = [];
          for (let index = 0; index < rawSlot.length; index += 1) {
            const child = await validateNode(
              rawSlot[index],
              [...path, 'slots', slotName, index],
              depth + 1,
            );
            if (child !== undefined) slotNodes.push(child);
          }
          slots[slotName] = slotNodes;
        }
      }
    }

    if (
      validId === undefined ||
      type === undefined ||
      definition === undefined ||
      normalizedProps === undefined
    ) {
      return undefined;
    }
    return {
      id: validId,
      type,
      props: normalizedProps,
      ...(children === undefined ? {} : { children }),
      ...(slots === undefined ? {} : { slots }),
    };
  }

  const root = await validateNode(input.root, ['root'], 1);
  if (issues.length > 0) return { ok: false, issues };
  if (root === undefined)
    return { ok: false, issues: [{ path: ['root'], message: 'Нет корневого блока' }] };
  return {
    ok: true,
    value: {
      contractVersion: BLOCKS_CONTRACT_VERSION,
      revision: revision as number,
      root,
    },
  };
}

/** Standard Schema-обёртка для PageDocument — удобно для команд и форм. */
export function pageDocumentSchema(
  registry: BlockRegistry,
  options: BlockValidationOptions = {},
): BlockSchema<PageDocument> {
  return {
    '~standard': {
      version: 1,
      vendor: 'angarika-blocks',
      validate: (value) => validatePageDocument(value, registry, options),
    },
  };
}

function resolveLimits(overrides: Partial<BlockLimits> | undefined): BlockLimits {
  const limits: BlockLimits = { ...DEFAULT_BLOCK_LIMITS, ...overrides };
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new RangeError(`blocks: ${name} должен быть положительным целым`);
    }
  }
  return limits;
}

function checkJsonValue(
  value: unknown,
  path: readonly (string | number)[],
  limits: BlockLimits,
  issues: BlockIssue[],
  active: Set<object>,
  nodeId: string | undefined,
): void {
  const push = (message: string): void => {
    issues.push({
      path: [...path],
      message,
      ...(nodeId === undefined ? {} : { nodeId }),
    });
  };
  if (value === null || typeof value === 'boolean') return;
  if (typeof value === 'string') {
    if (value.length > limits.maxStringLength)
      push(`Строка длиннее ${String(limits.maxStringLength)} символов`);
    return;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) push('Число должно быть конечным');
    return;
  }
  if (Array.isArray(value)) {
    if (active.has(value)) {
      push('Циклические значения недопустимы');
      return;
    }
    if (value.length > limits.maxArrayLength) {
      push(`Массив длиннее ${String(limits.maxArrayLength)} элементов`);
    }
    active.add(value);
    for (let index = 0; index < value.length; index += 1) {
      checkJsonValue(value[index], [...path, index], limits, issues, active, nodeId);
    }
    active.delete(value);
    return;
  }
  if (isPlainRecord(value)) {
    if (active.has(value)) {
      push('Циклические значения недопустимы');
      return;
    }
    active.add(value);
    for (const [key, item] of Object.entries(value)) {
      checkJsonValue(item, [...path, key], limits, issues, active, nodeId);
    }
    active.delete(value);
    return;
  }
  push('Значение должно быть JSON-совместимым');
}

function schemaPath(
  path: readonly (PropertyKey | { readonly key: PropertyKey })[] | undefined,
): (string | number)[] {
  if (path === undefined) return [];
  const result: (string | number)[] = [];
  for (const segment of path) {
    if (typeof segment === 'string' || typeof segment === 'number') result.push(segment);
    else if (typeof segment === 'object') {
      const key = segment.key;
      if (typeof key === 'string' || typeof key === 'number') result.push(key);
    }
  }
  return result;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value) as object | null;
  return prototype === Object.prototype || prototype === null;
}

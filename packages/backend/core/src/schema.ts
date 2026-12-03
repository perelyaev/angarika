/**
 * Standard Schema V1 — общий интерфейс схем валидации.
 *
 * Ядро говорит со стандартом напрямую, а не с zod/valibot/arktype: один
 * контракт покрывает экосистему, и отдельный адаптер под каждую библиотеку
 * не нужен. Исполнение при этом остаётся за портом — его можно заменить
 * на Rust, не меняя объявления роутов.
 *
 * Спецификация: https://standardschema.dev
 */

export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly '~standard': StandardSchemaV1Props<Input, Output>;
}

export interface StandardSchemaV1Props<Input = unknown, Output = Input> {
  readonly version: 1;
  readonly vendor: string;
  readonly validate: (
    value: unknown,
  ) => StandardSchemaV1Result<Output> | Promise<StandardSchemaV1Result<Output>>;
  readonly types?: StandardSchemaV1Types<Input, Output> | undefined;
}

export interface StandardSchemaV1Types<Input = unknown, Output = Input> {
  readonly input: Input;
  readonly output: Output;
}

export type StandardSchemaV1Result<T> = StandardSchemaV1Success<T> | StandardSchemaV1Failure;

export interface StandardSchemaV1Success<T> {
  readonly value: T;
}

export interface StandardSchemaV1Failure {
  readonly issues: readonly StandardSchemaV1Issue[];
}

export interface StandardSchemaV1Issue {
  readonly message: string;
  readonly path?: readonly (PropertyKey | StandardSchemaV1PathSegment)[] | undefined;
}

export interface StandardSchemaV1PathSegment {
  readonly key: PropertyKey;
}

export type SchemaIssues = readonly StandardSchemaV1Issue[];

/**
 * Схема вернула промис: в декларативном режиме async-валидация не поддерживается.
 *
 * Типизированный класс, а не подстрока в тексте: по api.md ошибки различаются
 * по instanceof/code, иначе первая же правка сообщения ломает классификацию.
 */
export class AsyncSchemaError extends Error {
  constructor(
    message = 'Async-схемы не поддерживаются в декларативном режиме; используйте ctx.validate()',
  ) {
    super(message);
    this.name = 'AsyncSchemaError';
  }
}

/** Схема вернула issues: для тех, кто вызывает стандарт напрямую, а не через порт. */
export class SchemaIssuesError extends Error {
  readonly issues: SchemaIssues;

  constructor(issues: SchemaIssues) {
    super('Ошибка валидации');
    this.name = 'SchemaIssuesError';
    this.issues = issues;
  }
}

/**
 * Единственная точка вызова Standard Schema в sync-режиме.
 *
 * И порт (ValidatorPort), и ctx.validate() идут через неё — проверка «это
 * промис?» живёт здесь, а не в трёх местах с разным поведением.
 */
export function validateStandardSchema<T>(schema: StandardSchemaV1<unknown, T>, value: unknown): T {
  const result = schema['~standard'].validate(value);

  if (result instanceof Promise) {
    throw new AsyncSchemaError();
  }

  if ('issues' in result) {
    throw new SchemaIssuesError(result.issues);
  }

  return result.value;
}

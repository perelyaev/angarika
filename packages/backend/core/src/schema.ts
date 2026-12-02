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

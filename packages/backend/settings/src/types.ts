/**
 * Минимальная копия Standard Schema V1.
 *
 * Пакет настроек не зависит от ядра и UI: структурный контракт позволяет
 * принимать zod, valibot, arktype и собственные схемы без адаптеров.
 */
export interface SettingsSchemaIssue {
  readonly message: string;
  readonly path?: readonly (PropertyKey | { readonly key: PropertyKey })[] | undefined;
}

export interface SettingsSchemaSuccess<T> {
  readonly value: T;
}

export interface SettingsSchemaFailure {
  readonly issues: readonly SettingsSchemaIssue[];
}

export type SettingsSchemaResult<T> = SettingsSchemaSuccess<T> | SettingsSchemaFailure;

export interface SettingsSchema<T> {
  readonly '~standard': {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (
      value: unknown,
    ) => SettingsSchemaResult<T> | Promise<SettingsSchemaResult<T>>;
  };
}

/** Подсказка для UI; реальная валидация всегда идёт через schema. */
export type SettingsInputKind = 'text' | 'textarea' | 'number' | 'boolean' | 'json';

export interface SettingDefinition<T = unknown> {
  readonly schema: SettingsSchema<T>;
  readonly default: T;
  readonly label?: string;
  readonly description?: string;
  readonly kind?: SettingsInputKind;
  readonly required?: boolean;
}

export type SettingsDefinitionMap = Readonly<Record<string, SettingDefinition>>;

export type SettingsValues<D extends SettingsDefinitionMap> = {
  readonly [K in keyof D]: D[K] extends SettingDefinition<infer T> ? T : never;
};

export type SettingsPatch<D extends SettingsDefinitionMap> = Partial<SettingsValues<D>>;

export interface SettingsSnapshot<Values = Record<string, unknown>> {
  readonly values: Values;
  readonly version: number;
  readonly updatedAt: string | null;
}

export interface SettingsUpdateOptions {
  /** Версия, которую видел автор изменения: защита от потери чужих правок. */
  readonly expectedVersion: number;
  /** Момент изменения; по умолчанию сейчас. Вынесен для детерминированных тестов. */
  readonly at?: string;
}

export interface SettingsUpdateResult<Values = Record<string, unknown>> {
  readonly values: Values;
  readonly version: number;
  readonly updatedAt: string;
  readonly changedKeys: readonly string[];
}

export interface SettingsFieldInfo {
  readonly key: string;
  readonly label: string;
  readonly description?: string;
  readonly kind: SettingsInputKind;
  readonly required: boolean;
  readonly defaultValue: unknown;
}

export interface SettingsIssue {
  readonly path: readonly (string | number)[];
  readonly message: string;
}

export interface SettingsStoreRecord {
  readonly values: Readonly<Record<string, unknown>>;
  readonly version: number;
  readonly updatedAt: string | null;
}

export interface SettingsStoreUpdate {
  readonly expectedVersion: number;
  readonly values: Readonly<Record<string, unknown>>;
  readonly updatedAt: string;
}

export type SettingsStoreWriteResult =
  | { readonly ok: true; readonly version: number }
  | { readonly ok: false; readonly currentVersion: number };

/** Порт хранения: одна запись на namespace, CAS по целочисленной версии. */
export interface SettingsStore {
  read(namespace: string): Promise<SettingsStoreRecord>;
  compareAndSet(namespace: string, update: SettingsStoreUpdate): Promise<SettingsStoreWriteResult>;
  close?(): void;
}

export interface Settings<D extends SettingsDefinitionMap> {
  readonly namespace: string;
  readonly definition: D;
  read(): Promise<SettingsSnapshot<SettingsValues<D>>>;
  get<K extends keyof SettingsValues<D>>(key: K): Promise<SettingsValues<D>[K]>;
  update(
    patch: SettingsPatch<D>,
    options: SettingsUpdateOptions,
  ): Promise<SettingsUpdateResult<SettingsValues<D>>>;
  describe(): readonly SettingsFieldInfo[];
}

import type { Command } from './types.js';

const COMMAND_NAME = /^[a-z][a-z0-9-]*(?::[a-z][a-z0-9-]*)*$/u;
const OPTION_FLAG = /^--[a-z][a-z0-9-]*$|^-[a-z]$/u;

function assertCommandShape(command: Command): void {
  if (!COMMAND_NAME.test(command.name)) {
    throw new TypeError(
      `angarika: недопустимое имя команды "${command.name}" — ожидается lower-kebab, двоеточия для групп`,
    );
  }

  if (command.description.trim() === '') {
    throw new TypeError(`angarika: команда "${command.name}" без описания`);
  }

  const optionNames = new Set<string>();
  const flags = new Set<string>();

  for (const option of command.options ?? []) {
    if (optionNames.has(option.name)) {
      throw new TypeError(`angarika: ${command.name}: дубликат опции "${option.name}"`);
    }
    optionNames.add(option.name);

    if (option.flags.length === 0) {
      throw new TypeError(`angarika: ${command.name}: у опции "${option.name}" нет флагов`);
    }

    for (const flag of option.flags) {
      if (!OPTION_FLAG.test(flag)) {
        throw new TypeError(`angarika: ${command.name}: недопустимый флаг "${flag}"`);
      }
      if (flags.has(flag)) {
        throw new TypeError(`angarika: ${command.name}: флаг "${flag}" объявлен дважды`);
      }
      flags.add(flag);
    }
  }

  const args = command.args ?? [];
  args.forEach((arg, index) => {
    if (arg.name.trim() === '') {
      throw new TypeError(`angarika: ${command.name}: позиционный аргумент без имени`);
    }
    if (arg.variadic === true && index !== args.length - 1) {
      throw new TypeError(
        `angarika: ${command.name}: variadic-аргумент "${arg.name}" должен быть последним`,
      );
    }
  });
}

function assertUnique(items: readonly string[], what: string): void {
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item)) throw new TypeError(`angarika: дубликат ${what}: "${item}"`);
    seen.add(item);
  }
}

/**
 * Реестр команд: имена, алиасы, порядок для help. Регистрация падает на
 * дубликатах и кривых декларациях — это ошибка кода, а не пользователя.
 */
export class CommandRegistry {
  readonly #commands = new Map<string, Command>();
  readonly #aliases = new Map<string, string>();

  register(command: Command): this {
    assertCommandShape(command);

    if (this.#commands.has(command.name)) {
      throw new TypeError(`angarika: команда "${command.name}" уже зарегистрирована`);
    }

    for (const alias of command.aliases ?? []) {
      if (this.#commands.has(alias) || this.#aliases.has(alias)) {
        throw new TypeError(`angarika: алиас "${alias}" уже занят`);
      }
    }

    this.#commands.set(command.name, command);
    for (const alias of command.aliases ?? []) this.#aliases.set(alias, command.name);

    return this;
  }

  get(name: string): Command | undefined {
    return this.#commands.get(name);
  }

  /** Поиск по имени или алиасу. */
  resolve(name: string): Command | undefined {
    const direct = this.#commands.get(name);
    if (direct !== undefined) return direct;

    const aliasTarget = this.#aliases.get(name);
    return aliasTarget === undefined ? undefined : this.#commands.get(aliasTarget);
  }

  list(): readonly Command[] {
    return [...this.#commands.values()];
  }

  names(): readonly string[] {
    return [...this.#commands.keys()];
  }
}

/** Регистрация без мутаций и с проверкой: удобно для плагинов и тестов. */
export function registerCommands(
  registry: CommandRegistry,
  commands: readonly Command[],
): CommandRegistry {
  assertUnique(
    commands.map((command) => command.name),
    'команды',
  );
  for (const command of commands) registry.register(command);

  return registry;
}

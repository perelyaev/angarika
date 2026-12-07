import { UsageError } from './errors.js';
import type { ArgSpec, OptionSpec, ParsedOptions } from './types.js';

export interface ParseSpec {
  readonly options?: readonly OptionSpec[];
  readonly args?: readonly ArgSpec[];
}

export interface ParseResult {
  readonly options: ParsedOptions;
  readonly positionals: readonly string[];
}

function findOption(byFlag: ReadonlyMap<string, OptionSpec>, flag: string): OptionSpec {
  const option = byFlag.get(flag);
  if (option === undefined) throw new UsageError(`неизвестный флаг: ${flag}`);

  return option;
}

function parseBooleanValue(option: OptionSpec, flag: string, inline: string): boolean {
  if (inline === 'true') return true;
  if (inline === 'false') return false;

  throw new UsageError(`флаг ${flag} принимает только true/false, получено: ${inline}`);
}

function readStringValue(
  flag: string,
  inline: string | undefined,
  argv: readonly string[],
  index: number,
): { readonly value: string; readonly consumed: number } {
  if (inline !== undefined) return { value: inline, consumed: 0 };

  const next = argv[index + 1];
  if (next === undefined || next.startsWith('--')) {
    throw new UsageError(`флаг ${flag} требует значение`);
  }

  return { value: next, consumed: 1 };
}

/**
 * Разбор argv по декларациям. Поддерживает `--flag`, `--flag=value`,
 * `--flag value`, `-h`, `--`-терминатор. Любая проблема — UsageError (exit 2).
 */
export function parseArgs(argv: readonly string[], spec: ParseSpec = {}): ParseResult {
  const byFlag = new Map<string, OptionSpec>();
  for (const option of spec.options ?? []) {
    for (const flag of option.flags) byFlag.set(flag, option);
  }

  const values: Record<string, string | boolean | undefined> = {};
  const positionals: string[] = [];

  let index = 0;
  while (index < argv.length) {
    const token = argv[index];
    if (token === undefined) break;

    if (token === '--') {
      positionals.push(...argv.slice(index + 1));
      break;
    }

    if (token.startsWith('--')) {
      const equals = token.indexOf('=');
      const flag = equals === -1 ? token : token.slice(0, equals);
      const inline = equals === -1 ? undefined : token.slice(equals + 1);
      const option = findOption(byFlag, flag);

      if (option.type === 'boolean') {
        values[option.name] = inline === undefined ? true : parseBooleanValue(option, flag, inline);
        index += 1;
        continue;
      }

      const read = readStringValue(flag, inline, argv, index);
      values[option.name] = read.value;
      index += read.consumed + 1;
      continue;
    }

    if (token.startsWith('-') && token !== '-') {
      const option = findOption(byFlag, token);

      if (option.type !== 'boolean') throw new UsageError(`флаг ${token} требует значение`);
      values[option.name] = true;
      index += 1;
      continue;
    }

    positionals.push(token);
    index += 1;
  }

  for (const option of spec.options ?? []) {
    if (values[option.name] !== undefined) continue;
    if (option.required === true) {
      throw new UsageError(`обязательный флаг не задан: ${option.flags[0] ?? option.name}`);
    }
    if (option.default !== undefined) values[option.name] = option.default;
  }

  validatePositionals(positionals, spec.args ?? []);

  return { options: values, positionals };
}

function validatePositionals(positionals: readonly string[], args: readonly ArgSpec[]): void {
  const variadicIndex = args.findIndex((arg) => arg.variadic === true);
  if (variadicIndex !== -1 && variadicIndex !== args.length - 1) {
    throw new UsageError(
      `variadic-аргумент "${args[variadicIndex]?.name ?? ''}" должен быть последним`,
    );
  }

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) break;

    if (arg.required === true && positionals[index] === undefined) {
      throw new UsageError(`обязательный аргумент не задан: <${arg.name}>`);
    }
  }

  if (variadicIndex === -1 && positionals.length > args.length) {
    const extra = positionals[args.length] ?? '';
    throw new UsageError(`лишний аргумент: ${extra}`);
  }
}

import { createAboutCommand } from './commands/about.js';
import { createAddCommand } from './commands/add.js';
import { createDbCommands } from './commands/db.js';
import { createDoctorCommand } from './commands/doctor.js';
import { createGenerateCommand } from './commands/generate.js';
import {
  createHelpCommand,
  generalHelpJson,
  printCommandHelp,
  printGeneralHelp,
} from './commands/help.js';
import { createMakeCommand } from './commands/make.js';
import { createNewCommand } from './commands/new.js';
import { createPagesBuildCommand } from './commands/pages.js';
import { createQueueWorkCommand } from './commands/queue.js';
import { createRouteListCommand } from './commands/route-list.js';
import { createDevCommand, createScriptCommand } from './commands/scripts.js';
import { discoverConfig, loadApp, loadConfig } from './config.js';
import { CliError, ExitCode, UsageError, errorMessage, isAbortError } from './errors.js';
import { GLOBAL_OPTIONS } from './globals.js';
import { createIo, type CliIo, type CliWriters } from './io.js';
import { readCliManifest, type CliManifest } from './manifest.js';
import { parseArgs } from './parser.js';
import { CommandRegistry } from './registry.js';
import type {
  Command,
  CommandContext,
  LoadedApp,
  LoadedConfig,
  OptionSpec,
  ParsedOptions,
} from './types.js';

export interface RunCliOptions {
  readonly cwd?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly signal?: AbortSignal | undefined;
  /** Перехват stdout: тесты и встраивание. Строки уже с переводом строки. */
  readonly out?: ((text: string) => void) | undefined;
  readonly err?: ((text: string) => void) | undefined;
  readonly color?: boolean | undefined;
  readonly interactive?: boolean | undefined;
}

/** Встроенные команды в порядке вывода help. */
export function createRegistry(manifest: CliManifest): CommandRegistry {
  const registry = new CommandRegistry();

  registry.register(createHelpCommand(registry, manifest));
  registry.register(createAboutCommand(manifest));
  registry.register(createDoctorCommand());
  registry.register(createRouteListCommand());
  registry.register(createMakeCommand('route'));
  registry.register(createMakeCommand('middleware'));
  registry.register(createAddCommand());
  registry.register(createNewCommand());
  registry.register(createDevCommand());
  registry.register(createScriptCommand('build'));
  registry.register(createScriptCommand('start'));
  registry.register(createPagesBuildCommand());
  registry.register(createGenerateCommand('client'));
  registry.register(createGenerateCommand('openapi'));
  registry.register(createGenerateCommand('mcp'));
  for (const command of createDbCommands()) registry.register(command);
  registry.register(createQueueWorkCommand());

  return registry;
}

interface CommandSplit {
  readonly commandName: string | null;
  readonly rest: readonly string[];
  readonly globalArgv: readonly string[];
}

function splitCommand(argv: readonly string[]): CommandSplit {
  const byFlag = new Map<string, OptionSpec>();
  for (const option of GLOBAL_OPTIONS) {
    for (const flag of option.flags) byFlag.set(flag, option);
  }

  const globalArgv: string[] = [];
  let index = 0;

  while (index < argv.length) {
    const token = argv[index];
    if (token === undefined) break;

    if (token === '--') {
      return { commandName: argv[index + 1] ?? null, rest: argv.slice(index + 2), globalArgv };
    }

    if (!token.startsWith('-') || token === '-') {
      return { commandName: token, rest: argv.slice(index + 1), globalArgv };
    }

    const equalsIndex = token.indexOf('=');
    const flag = equalsIndex === -1 ? token : token.slice(0, equalsIndex);
    const option = byFlag.get(flag);

    if (option === undefined) {
      // Неизвестный глобальный флаг: пусть parseArgs сформирует UsageError.
      return { commandName: null, rest: [], globalArgv: [...globalArgv, ...argv.slice(index)] };
    }

    globalArgv.push(token);

    if (option.type === 'string' && equalsIndex === -1) {
      const value = argv[index + 1];
      if (value !== undefined) globalArgv.push(value);
      index += 2;
      continue;
    }

    index += 1;
  }

  return { commandName: null, rest: [], globalArgv };
}

interface ContextInit {
  readonly command: Command;
  readonly args: readonly string[];
  readonly values: ParsedOptions;
  readonly cwd: string;
  readonly io: CliIo;
  readonly signal: AbortSignal;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly config: LoadedConfig | null;
}

function createContext(init: ContextInit): CommandContext {
  let appPromise: Promise<LoadedApp> | null = null;

  return {
    command: init.command.name,
    args: init.args,
    options: init.values,
    cwd: init.cwd,
    io: init.io,
    signal: init.signal,
    env: init.env,
    config: init.config,
    loadConfig(): Promise<LoadedConfig> {
      if (init.config === null) {
        return Promise.reject(
          new CliError(
            `внутренняя ошибка: команда ${init.command.name} не объявила requiresConfig`,
          ),
        );
      }

      return Promise.resolve(init.config);
    },
    async loadApp(): Promise<LoadedApp> {
      if (init.config === null) {
        throw new CliError(
          `внутренняя ошибка: команда ${init.command.name} не объявила requiresConfig`,
        );
      }

      appPromise ??= loadApp(init.config);
      return appPromise;
    },
  };
}

async function resolveConfig(
  explicit: string | boolean | undefined,
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<LoadedConfig> {
  const location = await discoverConfig({
    cwd,
    env,
    explicitPath: typeof explicit === 'string' ? explicit : undefined,
  });

  return loadConfig(location);
}

function handleError(
  io: CliIo,
  error: unknown,
  env: Readonly<Record<string, string | undefined>>,
): number {
  if (isAbortError(error)) return ExitCode.Interrupted;

  if (error instanceof CliError) {
    if (io.json) io.err(JSON.stringify({ error: error.message, code: error.code }, null, 2));
    else io.err(`angarika: ${error.message}`);

    return error.code;
  }

  if (env.ANGARIKA_DEBUG === '1' && error instanceof Error && error.stack !== undefined) {
    io.err(error.stack);
  } else {
    io.err(`angarika: ${errorMessage(error)}`);
  }

  return ExitCode.Error;
}

/**
 * Точка входа без побочных эффектов: возвращает код выхода, не вызывает
 * process.exit. Бин и тесты используют её одинаково.
 */
export async function runCli(
  argv: readonly string[],
  options: RunCliOptions = {},
): Promise<number> {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const writers: CliWriters = {
    out:
      options.out ??
      ((text: string): void => {
        process.stdout.write(text);
      }),
    err:
      options.err ??
      ((text: string): void => {
        process.stderr.write(text);
      }),
  };

  const rawJson = argv.includes('--json');
  const baseColor =
    options.color === true ||
    (options.color === undefined &&
      options.out === undefined &&
      process.stdout.isTTY &&
      env.NO_COLOR === undefined);

  let io = createIo(writers, { color: baseColor && !rawJson, json: rawJson });

  const controller = new AbortController();
  const signal = options.signal ?? controller.signal;

  try {
    const split = splitCommand(argv);
    const early = parseArgs(split.globalArgv, { options: GLOBAL_OPTIONS, args: [] });
    const manifest = readCliManifest();
    const registry = createRegistry(manifest);

    if (split.commandName === null) {
      const json = early.options.json === true;
      io = createIo(writers, { color: baseColor && !json, json });

      if (early.options.version === true) {
        io.out(`${manifest.name} ${manifest.version}`);
        return ExitCode.Ok;
      }

      if (json) io.outJson(generalHelpJson(registry));
      else printGeneralHelp(io, registry, manifest);

      return ExitCode.Ok;
    }

    const command = registry.resolve(split.commandName);
    if (command === undefined) {
      throw new UsageError(
        `неизвестная команда: ${split.commandName}\nЗапустите "angarika help" для списка команд.`,
      );
    }

    const parsed = parseArgs(split.rest, {
      options: [...GLOBAL_OPTIONS, ...(command.options ?? [])],
      args: command.args ?? [],
    });
    const values: Record<string, string | boolean | undefined> = {
      ...early.options,
      ...parsed.options,
    };
    const json = values.json === true;
    const interactive = options.interactive ?? values['no-input'] !== true;

    io = createIo(writers, { color: baseColor && !json, json, interactive });

    if (values.version === true) {
      io.out(`${manifest.name} ${manifest.version}`);
      return ExitCode.Ok;
    }

    if (values.help === true) {
      printCommandHelp(io, command, manifest);
      return ExitCode.Ok;
    }

    if (command.planned === true) {
      throw new CliError(
        `команда ${command.name} появится в следующем релизе; следите за CHANGELOG.`,
      );
    }

    if (signal.aborted) return ExitCode.Interrupted;

    const config =
      command.requiresConfig === true ? await resolveConfig(values.config, cwd, env) : null;

    const context = createContext({
      command,
      args: parsed.positionals,
      values,
      cwd,
      io,
      signal,
      env,
      config,
    });

    const code = await command.run(context);

    // Команда сама решает, что значит сигнал: `dev --web` и `queue:work`
    // завершают работу/дренируют очередь и возвращают 0 или 130 явно.
    return code;
  } catch (error) {
    return handleError(io, error, env);
  }
}

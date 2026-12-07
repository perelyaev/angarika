import { contractVersion } from '../contract.js';
import { UsageError } from '../errors.js';
import { GLOBAL_OPTIONS } from '../globals.js';
import { paint } from '../io.js';
import type { CliIo } from '../io.js';
import type { CliManifest } from '../manifest.js';
import type { CommandRegistry } from '../registry.js';
import { defineCommand, type Command, type OptionSpec } from '../types.js';

export const DOCS_URL = 'https://angarika.ru';
export const REPOSITORY_URL = 'https://github.com/angarika-ru/angarika';

function usageLine(command: Command): string {
  const args = (command.args ?? []).map((arg) => {
    if (arg.required === true && arg.variadic === true) return `<${arg.name}>...`;
    if (arg.required === true) return `<${arg.name}>`;
    if (arg.variadic === true) return `[<${arg.name}>...]`;
    return `[${arg.name}]`;
  });

  return ['angarika', command.name, ...args].join(' ');
}

function optionLabel(option: OptionSpec): string {
  const flags = option.flags.join(', ');
  return option.type === 'string' ? `${flags} <${option.name}>` : flags;
}

function optionLines(options: readonly OptionSpec[]): string[] {
  if (options.length === 0) return ['  (нет)'];

  const labels = options.map(optionLabel);
  const width = Math.max(...labels.map((label) => label.length));

  return options.map(
    (option, index) => `  ${(labels[index] ?? '').padEnd(width)}  ${option.description}`,
  );
}

export function printGeneralHelp(
  io: CliIo,
  registry: CommandRegistry,
  manifest: CliManifest,
): void {
  const commands = registry.list();
  const width = Math.max(...commands.map((command) => command.name.length));

  io.out(`${paint(io, 'bold', 'angarika')} ${manifest.version} — CLI Angarika`);
  io.out('');
  io.out('Usage: angarika <command> [options]');
  io.out('');
  io.out('Commands:');

  for (const command of commands) {
    const name = paint(io, 'cyan', command.name.padEnd(width));
    const planned = command.planned === true ? paint(io, 'dim', ' (planned)') : '';
    io.out(`  ${name}  ${command.description}${planned}`);
  }

  io.out('');
  io.out('Global options:');
  for (const line of optionLines(GLOBAL_OPTIONS)) io.out(line);

  io.out('');
  io.out('Run "angarika help <command>" for command details.');
  io.out(`Docs: ${DOCS_URL}`);
}

export function printCommandHelp(io: CliIo, command: Command, manifest: CliManifest): void {
  io.out(`Usage: ${usageLine(command)}`);
  io.out('');
  io.out(command.description);

  if (command.planned === true) {
    io.out('');
    io.out(paint(io, 'yellow', 'Команда зарезервирована и появится в следующем релизе.'));
  }

  const aliases = command.aliases ?? [];
  if (aliases.length > 0) {
    io.out('');
    io.out(`Aliases: ${aliases.join(', ')}`);
  }

  const args = command.args ?? [];
  if (args.length > 0) {
    io.out('');
    io.out('Arguments:');
    const width = Math.max(...args.map((arg) => arg.name.length + 2));
    for (const arg of args) {
      const label = arg.required === true ? `<${arg.name}>` : `[${arg.name}]`;
      io.out(`  ${label.padEnd(width)}  ${arg.description}`);
    }
  }

  const ownOptions = command.options ?? [];
  if (ownOptions.length > 0) {
    io.out('');
    io.out('Options:');
    for (const line of optionLines(ownOptions)) io.out(line);
  }

  io.out('');
  io.out('Global options:');
  for (const line of optionLines(GLOBAL_OPTIONS)) io.out(line);

  io.out('');
  io.out(`Docs: ${DOCS_URL}`);
  io.out(`CLI: ${manifest.name} ${manifest.version}, contract ${String(contractVersion)}`);
}

export function generalHelpJson(registry: CommandRegistry): Record<string, unknown> {
  return {
    contractVersion,
    commands: registry.list().map((command) => ({
      name: command.name,
      aliases: command.aliases ?? [],
      description: command.description,
      planned: command.planned === true,
    })),
  };
}

export function createHelpCommand(registry: CommandRegistry, manifest: CliManifest): Command {
  return defineCommand({
    name: 'help',
    description: 'Справка по CLI или по конкретной команде',
    args: [
      {
        name: 'command',
        description: 'Имя команды (например route:list)',
        required: false,
      },
    ],
    run(context): number {
      const requested = context.args[0];

      if (context.io.json) {
        if (requested !== undefined) {
          const command = registry.resolve(requested);
          if (command === undefined) {
            throw new UsageError(`неизвестная команда: ${requested}`);
          }
          context.io.outJson({
            contractVersion,
            command: {
              name: command.name,
              aliases: command.aliases ?? [],
              description: command.description,
              planned: command.planned === true,
              usage: usageLine(command),
            },
          });
          return 0;
        }

        context.io.outJson(generalHelpJson(registry));
        return 0;
      }

      if (requested === undefined) {
        printGeneralHelp(context.io, registry, manifest);
        return 0;
      }

      const command = registry.resolve(requested);
      if (command === undefined) {
        throw new UsageError(`неизвестная команда: ${requested}`);
      }

      printCommandHelp(context.io, command, manifest);
      return 0;
    },
  });
}

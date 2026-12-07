import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { CliError, UsageError, errorMessage } from '../errors.js';
import {
  DEFAULT_MIDDLEWARE_DIR,
  DEFAULT_ROUTE_DIR,
  isRouteMethod,
  middlewareTemplate,
  routeTemplate,
  sanitizeName,
} from '../templates.js';
import { defineCommand, type Command } from '../types.js';
import { displayPath } from '../util.js';
import { fileExists } from '../project.js';
import { requireConfig } from './shared.js';

export type MakeKind = 'route' | 'middleware';

function describeDirs(kind: MakeKind): string {
  return kind === 'route' ? 'src/routes' : 'src/middleware';
}

export function createMakeCommand(kind: MakeKind): Command {
  const name = `make:${kind}`;
  const templateRoot = kind === 'route' ? DEFAULT_ROUTE_DIR : DEFAULT_MIDDLEWARE_DIR;

  return defineCommand({
    name,
    description:
      kind === 'route' ? 'Создать файл роута в каталоге routes' : 'Создать файл middleware',
    requiresConfig: true,
    args: [
      {
        name: 'name',
        description:
          kind === 'route'
            ? 'Имя роута: "User Profile" или "user-profile"'
            : 'Имя middleware: "Request Log" или "request-log"',
        required: true,
      },
    ],
    options: [
      {
        name: 'dir',
        flags: ['--dir'],
        type: 'string',
        description: `Каталог назначения (по умолчанию ${describeDirs(kind)})`,
      },
      ...(kind === 'route'
        ? ([
            {
              name: 'method',
              flags: ['--method'],
              type: 'string',
              description:
                'HTTP-метод: GET (по умолчанию), POST, PUT, PATCH, DELETE, HEAD, OPTIONS',
            },
          ] as const)
        : []),
    ],
    run: async (context) => {
      const config = requireConfig(context);
      const rawName = context.args[0] ?? '';
      const parts = sanitizeName(rawName);

      if (parts === null) {
        throw new UsageError(
          `${name}: недопустимое имя "${rawName}" — нужно хотя бы одно из [a-z0-9]`,
        );
      }

      const dirOption = context.options.dir;
      const targetDir =
        typeof dirOption === 'string'
          ? resolve(context.cwd, dirOption)
          : resolve(
              config.dir,
              kind === 'route'
                ? (config.config.routesDir ?? templateRoot)
                : (config.config.middlewareDir ?? templateRoot),
            );

      let content: string;
      if (kind === 'route') {
        const rawMethod = context.options.method;
        const method = typeof rawMethod === 'string' ? rawMethod.toUpperCase() : 'GET';
        if (!isRouteMethod(method)) {
          throw new UsageError(`${name}: неподдерживаемый метод "${method}"`);
        }
        content = routeTemplate(parts, method);
      } else {
        content = middlewareTemplate(parts);
      }

      const filePath = join(targetDir, `${parts.file}.ts`);
      const display = displayPath(filePath, context.cwd);
      const exists = await fileExists(filePath);
      const force = context.options.force === true;
      const dryRun = context.options['dry-run'] === true;

      if (exists && !force) {
        throw new CliError(
          `файл уже существует: ${display}. Используйте --force, чтобы перезаписать.`,
        );
      }

      if (dryRun) {
        const action = exists ? 'would overwrite' : 'would create';
        if (context.io.json) {
          context.io.outJson({
            command: name,
            dryRun: true,
            files: [{ path: display, action: exists ? 'overwrite' : 'create' }],
          });
        } else {
          context.io.out(`${action} ${display}`);
        }
        return 0;
      }

      try {
        await mkdir(dirname(filePath), { recursive: true });
        await writeFile(filePath, content, 'utf8');
      } catch (error) {
        throw new CliError(`${name}: не удалось записать ${display}: ${errorMessage(error)}`);
      }

      if (context.io.json) {
        context.io.outJson({
          command: name,
          dryRun: false,
          files: [{ path: display, action: exists ? 'overwritten' : 'created' }],
        });
      } else {
        context.io.out(`${exists ? 'overwritten' : 'created'} ${display}`);
      }

      return 0;
    },
  });
}

import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { scanApp, type AppRoute } from '@angarika/approuter';
import { contractVersion } from '../contract.js';
import { CliError } from '../errors.js';
import { renderTable } from '../io.js';
import { defineCommand, type Command, type CommandContext } from '../types.js';
import { requireConfig } from './shared.js';
import { scanRoutes, type ScannedRoute } from '../route-scan.js';

interface RouteRow {
  readonly method: string;
  readonly path: string;
  readonly guards?: readonly string[];
  readonly description?: string;
}

function routeRows(
  routes: readonly {
    method: string;
    path: string;
    description?: string;
    guards?: readonly { name: string }[];
  }[],
): RouteRow[] {
  return routes.map((route) => ({
    method: route.method,
    path: route.path,
    ...(route.guards !== undefined && route.guards.length > 0
      ? { guards: route.guards.map((guard) => guard.name) }
      : {}),
    ...(route.description === undefined ? {} : { description: route.description }),
  }));
}

async function hasAppDirectory(root: string): Promise<boolean> {
  try {
    await access(join(root, 'app'));
    return true;
  } catch {
    return false;
  }
}

async function hasDirectory(root: string, name: string): Promise<boolean> {
  try {
    await access(join(root, name));
    return true;
  } catch {
    return false;
  }
}

async function scanOrThrow<T>(scan: () => Promise<T>): Promise<T> {
  try {
    return await scan();
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError(error instanceof Error ? error.message : String(error));
  }
}

interface AppRouterRow {
  readonly kind: AppRoute['kind'];
  readonly method: string;
  readonly path: string;
  readonly file: string;
  readonly layouts: readonly string[];
  readonly operationId?: string;
  readonly catchAll?: 'required' | 'optional';
}

function filterAppRouterRows(
  rows: readonly AppRouterRow[],
  filter: string | undefined,
): AppRouterRow[] {
  if (filter === undefined || filter.trim() === '') return [...rows];
  const needle = filter.toLowerCase();
  return rows.filter((row) =>
    [row.file, row.method, row.path, row.kind, row.operationId ?? '']
      .join(' ')
      .toLowerCase()
      .includes(needle),
  );
}

function filterRows(rows: readonly ScannedRoute[], filter: string | undefined): ScannedRoute[] {
  if (filter === undefined || filter.trim() === '') return [...rows];
  const needle = filter.toLowerCase();

  return rows.filter((row) =>
    [row.file, row.method, row.route, row.source, row.operationId]
      .join(' ')
      .toLowerCase()
      .includes(needle),
  );
}

function scannedJson(rows: readonly ScannedRoute[]): unknown {
  return {
    contractVersion,
    count: rows.length,
    routes: rows.map((row) => ({
      file: row.file,
      method: row.method,
      // Каноническая модель: path; route — совместимый алиас app/-сканера.
      path: row.route,
      route: row.route,
      source: row.source,
      operationId: row.operationId,
      ...(row.cache === undefined ? {} : { cache: row.cache }),
      ...(row.tags === undefined ? {} : { tags: row.tags }),
      exports: row.exports,
    })),
  };
}

function renderScanned(
  context: CommandContext,
  rows: readonly ScannedRoute[],
  verbose: boolean,
): void {
  if (rows.length === 0) {
    context.io.out('маршруты не найдены');
    return;
  }

  const headers = ['FILE', 'METHOD', 'ROUTE', 'SOURCE'];
  if (verbose) headers.push('OPERATION', 'CACHE', 'TAGS');

  const tableRows = rows.map((row) => [
    row.file,
    row.method,
    row.route,
    row.source,
    ...(verbose ? [row.operationId, row.cache ?? '', row.tags?.join(', ') ?? ''] : []),
  ]);

  context.io.out(renderTable(headers, tableRows));
}

export function createRouteListCommand(): Command {
  return defineCommand({
    name: 'route:list',
    description: 'Показать IR-маршруты или страницы app/ и src/app/ без запуска сервера',
    requiresConfig: true,
    options: [
      {
        name: 'filter',
        flags: ['--filter'],
        type: 'string',
        description: 'Фильтр по FILE/METHOD/PATH/KIND/SOURCE/operationId',
      },
      {
        name: 'verbose',
        flags: ['--verbose'],
        type: 'boolean',
        description: 'Показать operationId, layouts (src/app), cache и tags (app/)',
      },
    ],
    run: async (context) => {
      const config = requireConfig(context);
      const projectRoot = config.dir;
      const filter =
        typeof context.options.filter === 'string' ? context.options.filter : undefined;
      const verbose = context.options.verbose === true;

      if (await hasAppDirectory(projectRoot)) {
        const scanned = filterRows((await scanRoutes(projectRoot)).routes, filter);

        if (context.io.json) {
          context.io.outJson(scannedJson(scanned));
          return 0;
        }

        renderScanned(context, scanned, verbose);
        return 0;
      }

      if (await hasDirectory(projectRoot, 'src/app')) {
        const scanned = await scanOrThrow(() => scanApp(join(projectRoot, 'src', 'app')));
        if (scanned.routes.length > 0 || scanned.layouts.length > 0) {
          const rows = filterAppRouterRows(
            scanned.routes.map((route) => ({
              kind: route.kind,
              method: route.method,
              path: route.path,
              file: route.file,
              layouts: route.layouts,
              ...(route.operationId === undefined ? {} : { operationId: route.operationId }),
              ...(route.catchAll === undefined ? {} : { catchAll: route.catchAll }),
            })),
            filter,
          );

          if (context.io.json) {
            context.io.outJson({
              contractVersion,
              count: rows.length,
              routes: rows.map((row) => ({ ...row, route: row.path })),
            });
            return 0;
          }

          if (rows.length === 0) {
            context.io.out('маршруты не найдены');
            return 0;
          }

          const headers = ['KIND', 'METHOD', 'PATH', 'FILE'];
          if (verbose) headers.push('OPERATION', 'LAYOUTS');
          context.io.out(
            renderTable(
              headers,
              rows.map((row) => [
                row.kind,
                row.method,
                row.path,
                row.file,
                ...(verbose ? [row.operationId ?? '', row.layouts.join(', ')] : []),
              ]),
            ),
          );
          return 0;
        }
      }

      const loaded = await context.loadApp();
      const allRows = routeRows(loaded.app.routes());
      const rows =
        filter === undefined || filter.trim() === ''
          ? allRows
          : allRows.filter((row) =>
              [row.method, row.path, ...(row.guards ?? []), row.description ?? '']
                .join(' ')
                .toLowerCase()
                .includes(filter.toLowerCase()),
            );
      const withGuards = rows.some((row) => row.guards !== undefined);
      const withDescription = rows.some((row) => row.description !== undefined);

      if (context.io.json) {
        context.io.outJson({
          contractVersion,
          count: rows.length,
          // Каноническая модель: path; route — совместимый алиас IR.
          routes: rows.map((row) => ({ ...row, route: row.path })),
        });
        return 0;
      }

      if (rows.length === 0) {
        context.io.out('маршруты не найдены');
        return 0;
      }

      const headers = [
        'METHOD',
        'PATH',
        ...(withGuards ? ['GUARDS'] : []),
        ...(withDescription ? ['DESCRIPTION'] : []),
      ];
      const tableRows = rows.map((row) => [
        row.method,
        row.path,
        ...(withGuards ? [row.guards?.join(', ') ?? ''] : []),
        ...(withDescription ? [row.description ?? ''] : []),
      ]);

      context.io.out(renderTable(headers, tableRows));
      return 0;
    },
  });
}

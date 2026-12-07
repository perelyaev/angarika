import { contractVersion } from '../contract.js';
import { renderTable } from '../io.js';
import { defineCommand, type Command } from '../types.js';
import { requireConfig } from './shared.js';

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

export function createRouteListCommand(): Command {
  return defineCommand({
    name: 'route:list',
    description: 'Показать IR-маршруты приложения без запуска сервера',
    requiresConfig: true,
    run: async (context) => {
      requireConfig(context);

      const loaded = await context.loadApp();
      const rows = routeRows(loaded.app.routes());
      const withGuards = rows.some((row) => row.guards !== undefined);
      const withDescription = rows.some((row) => row.description !== undefined);

      if (context.io.json) {
        context.io.outJson({
          contractVersion,
          count: rows.length,
          routes: rows,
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

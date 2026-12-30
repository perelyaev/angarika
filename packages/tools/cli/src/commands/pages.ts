import { defineCommand, type Command } from '../types.js';
import { requireConfig } from './shared.js';
import {
  buildProjectPages,
  countBuiltPages,
  DEFAULT_PAGES_BUILD_DIR,
  DEFAULT_PAGES_ROOT,
  watchProjectPages,
} from '../pages.js';

export function createPagesBuildCommand(): Command {
  return defineCommand({
    name: 'pages:build',
    description:
      'Собрать app/ или src/app/ *.tsx и page.md в .angarika/pages через @angarika/render',
    requiresConfig: true,
    options: [
      {
        name: 'root',
        flags: ['--root'],
        type: 'string',
        description: 'Каталог приложения (по умолчанию app, если нет — src/app)',
        default: DEFAULT_PAGES_ROOT,
      },
      {
        name: 'build-dir',
        flags: ['--build-dir'],
        type: 'string',
        description: 'Каталог сборки (по умолчанию .angarika/pages)',
        default: DEFAULT_PAGES_BUILD_DIR,
      },
      {
        name: 'watch',
        flags: ['--watch'],
        type: 'boolean',
        description: 'Пересобирать страницы при изменениях app/ до SIGINT',
      },
      {
        name: 'no-client',
        flags: ['--no-client'],
        type: 'boolean',
        description: "Не собирать клиентский граф ('use client')",
      },
    ],
    run: async (context) => {
      const config = requireConfig(context);
      const root =
        typeof context.options.root === 'string' ? context.options.root : DEFAULT_PAGES_ROOT;
      const buildDir =
        typeof context.options['build-dir'] === 'string'
          ? context.options['build-dir']
          : DEFAULT_PAGES_BUILD_DIR;
      const clientDir = context.options['no-client'] === true ? null : undefined;

      if (context.options.watch === true) {
        await watchProjectPages(
          config.dir,
          { root, buildDir },
          {
            signal: context.signal,
            onBuild: (manifest) => {
              if (context.io.json) {
                context.io.outJson({ event: 'build', command: 'pages:build', ...manifest });
                return;
              }

              const count = countBuiltPages(manifest.pages);
              context.io.out(`собрано страниц: ${String(count)}`);
              context.io.out(`hash: ${manifest.hash}`);
            },
            onError: (error) => {
              const message = error instanceof Error ? error.message : String(error);
              if (context.io.json) {
                context.io.outJson({ event: 'error', command: 'pages:build', message });
              } else {
                context.io.err(`pages:build: ${message}`);
              }
            },
          },
        );
        return 0;
      }

      const manifest = await buildProjectPages(config.dir, {
        root,
        buildDir,
        ...(clientDir === null ? { clientDir: null } : {}),
      });
      const pages = manifest.pages;

      if (context.io.json) {
        context.io.outJson({
          command: 'pages:build',
          root,
          buildDir,
          ...manifest,
        });
        return 0;
      }

      context.io.out(`собрано страниц: ${String(countBuiltPages(pages))}`);
      context.io.out(`build: ${buildDir}`);
      if (manifest.client !== undefined) {
        context.io.out(
          `client: ${manifest.client.clientDir} (${String(manifest.client.modules.length)})`,
        );
      }

      context.io.out(`hash: ${manifest.hash}`);

      return 0;
    },
  });
}

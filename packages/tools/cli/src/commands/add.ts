import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { CliError, UsageError, errorMessage } from '../errors.js';
import { fileExists, findProjectManifest } from '../project.js';
import { defineCommand, type Command } from '../types.js';
import { displayPath } from '../util.js';
import {
  WEB_FRAMEWORKS,
  isWebFramework,
  staleFrameworkFiles,
  webPackageFiles,
  type WebFramework,
} from '../web.js';

interface PlannedFile {
  readonly relative: string;
  readonly path: string;
  readonly exists: boolean;
}

function parseFramework(value: string | undefined): WebFramework {
  const framework = value?.trim().toLowerCase() ?? '';

  if (framework === '') {
    throw new UsageError(
      `add render: укажите framework — ${WEB_FRAMEWORKS.join('|')} ` +
        '(например: angarika add render react)',
    );
  }

  if (!isWebFramework(framework)) {
    throw new UsageError(
      `add render: неизвестный framework "${value ?? ''}" — доступно: ${WEB_FRAMEWORKS.join(', ')}`,
    );
  }

  return framework;
}

export function createAddCommand(): Command {
  return defineCommand({
    name: 'add',
    description: 'Добавить интеграцию в проект: add render react|vue (web/ + Vite)',
    args: [
      {
        name: 'target',
        description: 'Что добавить: render (фронтенд в отдельном пакете web/)',
        required: true,
      },
      {
        name: 'framework',
        description: 'react или vue (для add render)',
        required: false,
      },
    ],
    run: async (context) => {
      const target = (context.args[0] ?? '').trim();

      if (target !== 'render') {
        throw new UsageError(
          `add: неизвестная цель "${target}" — доступно: render ${WEB_FRAMEWORKS.join('|')}`,
        );
      }

      const framework = parseFramework(context.args[1]);
      const project = await findProjectManifest(context.cwd);

      if (project === null) {
        throw new CliError(
          `add: package.json не найден в ${context.cwd} и выше — команда работает в проекте Angarika`,
        );
      }

      const projectName =
        typeof project.manifest.name === 'string' && project.manifest.name.trim() !== ''
          ? project.manifest.name
          : 'angarika-app';
      const files = webPackageFiles({ framework, projectName });
      const force = context.options.force === true;
      const dryRun = context.options['dry-run'] === true;

      const planned: PlannedFile[] = [];
      for (const relative of Object.keys(files)) {
        const path = join(project.dir, relative);
        const exists = await fileExists(path);

        // Без --force чужой web/ не трогаем: молчаливая перезапись чужого
        // фронтенда дороже, чем один лишний флаг.
        if (exists && !force) {
          throw new CliError(
            `файл уже существует: ${displayPath(path, context.cwd)}. ` +
              'Используйте --force, чтобы перезаписать, или --dry-run, чтобы увидеть план.',
          );
        }

        planned.push({ relative, path, exists });
      }

      if (dryRun) {
        if (context.io.json) {
          context.io.outJson({
            command: 'add',
            target: 'render',
            framework,
            dryRun: true,
            files: planned.map((file) => ({
              path: displayPath(file.path, context.cwd),
              action: file.exists ? 'overwrite' : 'create',
            })),
          });
        } else {
          for (const file of planned) {
            context.io.out(
              `would ${file.exists ? 'overwrite' : 'create'} ${displayPath(file.path, context.cwd)}`,
            );
          }
          context.io.out(`would add render ${framework} → web/`);
        }

        return 0;
      }

      try {
        for (const [relative, content] of Object.entries(files)) {
          const path = join(project.dir, relative);
          await mkdir(dirname(path), { recursive: true });
          await writeFile(path, content, 'utf8');
        }

        if (force) {
          // Смена framework: entry-файлы другого варианта удаляем, иначе в web/
          // останутся main.tsx + App.vue и сборка станет неоднозначной.
          for (const relative of staleFrameworkFiles(framework)) {
            await rm(join(project.dir, relative), { force: true });
          }
        }
      } catch (error) {
        throw new CliError(`add render: не удалось записать web/: ${errorMessage(error)}`);
      }

      if (context.io.json) {
        context.io.outJson({
          command: 'add',
          target: 'render',
          framework,
          dryRun: false,
          files: planned.map((file) => ({
            path: displayPath(file.path, context.cwd),
            action: file.exists ? 'overwrite' : 'create',
          })),
        });
      } else {
        context.io.out(`added render ${framework} → ${displayPath(project.dir, context.cwd)}/web`);
        context.io.out('next: cd web && npm install && npm run dev');
        context.io.out('backend package.json не изменён: UI-зависимости живут в web/');
      }

      return 0;
    },
  });
}

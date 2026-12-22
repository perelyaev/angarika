import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  PWA_APP_REGISTRATION,
  PWA_CHECK_SCRIPT,
  PWA_DEPENDENCY_RANGE,
  PWA_ROUTES,
  PWA_TSX_RANGE,
  pwaFiles,
} from '@angarika/pwa/cli';
import { CliError, ExitCode, UsageError, errorMessage } from '../errors.js';
import { fileExists, findProjectManifest, type ProjectManifest } from '../project.js';
import { patchAppRegistration } from '../app-patch.js';
import { scanProjectRoutes } from '../project-routes.js';
import { defineCommand, type Command, type CommandContext } from '../types.js';
import { displayPath, isRecord } from '../util.js';
import { legacyVueFiles, webPackageFiles } from '../web.js';
import { uiPackageFiles } from '../ui.js';

/** Итоговая проверка проекта: doctor + PWA-контракт; появляется вместе с add pwa. */
const DEPLOY_CHECK_SCRIPT = 'npm run doctor && npm run pwa:check';

interface PlannedFile {
  readonly relative: string;
  readonly path: string;
  readonly exists: boolean;
}

type PwaFileAction = 'create' | 'overwrite' | 'unchanged' | 'conflict';
type PwaAppAction = 'modify' | 'unchanged' | 'manual';

interface PwaFilePlan {
  readonly relative: string;
  readonly path: string;
  readonly action: PwaFileAction;
  readonly content: string | Uint8Array;
}

type UiFileAction = 'create' | 'overwrite' | 'unchanged' | 'conflict';

interface UiFilePlan {
  readonly relative: string;
  readonly path: string;
  readonly action: UiFileAction;
  readonly content: string;
}

interface PwaPackagePlan {
  readonly content: string | undefined;
  readonly changed: boolean;
  readonly actions: readonly string[];
  readonly conflicts: readonly string[];
}

function planPwaPackage(manifest: Record<string, unknown>, force: boolean): PwaPackagePlan {
  const updated = JSON.parse(JSON.stringify(manifest)) as Record<string, unknown>;
  const readSection = (name: string): Record<string, unknown> => {
    const raw = updated[name];
    if (raw === undefined) return {};
    if (!isRecord(raw)) {
      throw new CliError(`add pwa: package.json поле "${name}" должно быть объектом`);
    }
    return raw;
  };
  const dependencies = readSection('dependencies');
  const devDependencies = readSection('devDependencies');
  const scripts = readSection('scripts');
  const actions: string[] = [];
  const conflicts: string[] = [];
  let changed = false;

  const ensure = (name: string): Record<string, unknown> => {
    const raw = updated[name] ?? {};
    if (!isRecord(raw)) {
      throw new CliError(`add pwa: package.json поле "${name}" должно быть объектом`);
    }
    updated[name] = raw;
    return raw;
  };

  const pwaInDependencies = typeof dependencies['@angarika/pwa'] === 'string';
  const pwaInDevDependencies = typeof devDependencies['@angarika/pwa'] === 'string';
  const pwaRange = pwaInDependencies
    ? (dependencies['@angarika/pwa'] as string)
    : pwaInDevDependencies
      ? (devDependencies['@angarika/pwa'] as string)
      : PWA_DEPENDENCY_RANGE;
  if (!pwaInDependencies) {
    ensure('dependencies')['@angarika/pwa'] = pwaRange;
    if (pwaInDevDependencies) {
      delete devDependencies['@angarika/pwa'];
      if (Object.keys(devDependencies).length === 0) delete updated.devDependencies;
      actions.push(`move @angarika/pwa@${pwaRange} from devDependencies to dependencies`);
    } else {
      actions.push(`add dependency @angarika/pwa@${pwaRange}`);
    }
    changed = true;
  }

  const hasTsx = typeof dependencies.tsx === 'string' || typeof devDependencies.tsx === 'string';
  if (!hasTsx) {
    ensure('devDependencies').tsx = PWA_TSX_RANGE;
    actions.push(`add devDependency tsx@${PWA_TSX_RANGE}`);
    changed = true;
  }

  const existingScript = scripts['pwa:check'];
  if (existingScript === undefined) {
    ensure('scripts')['pwa:check'] = PWA_CHECK_SCRIPT;
    actions.push(`add script pwa:check = ${PWA_CHECK_SCRIPT}`);
    changed = true;
  } else if (existingScript !== PWA_CHECK_SCRIPT) {
    if (force) {
      ensure('scripts')['pwa:check'] = PWA_CHECK_SCRIPT;
      actions.push(`replace script pwa:check = ${PWA_CHECK_SCRIPT}`);
      changed = true;
    } else {
      conflicts.push(
        `scripts["pwa:check"] уже существует: ${JSON.stringify(existingScript)} ` +
          `(ожидается ${JSON.stringify(PWA_CHECK_SCRIPT)})`,
      );
    }
  }

  const existingDeployCheck = scripts['deploy-check'];
  if (existingDeployCheck === undefined) {
    ensure('scripts')['deploy-check'] = DEPLOY_CHECK_SCRIPT;
    actions.push(`add script deploy-check = ${DEPLOY_CHECK_SCRIPT}`);
    changed = true;
  } else if (existingDeployCheck !== DEPLOY_CHECK_SCRIPT) {
    if (force) {
      ensure('scripts')['deploy-check'] = DEPLOY_CHECK_SCRIPT;
      actions.push(`replace script deploy-check = ${DEPLOY_CHECK_SCRIPT}`);
      changed = true;
    } else {
      conflicts.push(
        `scripts["deploy-check"] уже существует: ${JSON.stringify(existingDeployCheck)} ` +
          `(ожидается ${JSON.stringify(DEPLOY_CHECK_SCRIPT)})`,
      );
    }
  }

  return {
    content: changed ? `${JSON.stringify(updated, null, 2)}\n` : undefined,
    changed,
    actions,
    conflicts,
  };
}

async function runAddPwa(context: CommandContext, project: ProjectManifest): Promise<number> {
  const force = context.options.force === true;
  const dryRun = context.options['dry-run'] === true;
  const files = pwaFiles();
  const planned: PwaFilePlan[] = [];
  let conflictMessage: string | undefined;

  for (const [relative, content] of Object.entries(files)) {
    const path = join(project.dir, relative);
    const expected =
      typeof content === 'string' ? Buffer.from(content, 'utf8') : Buffer.from(content);
    let existing: Buffer | undefined;
    try {
      existing = await readFile(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new CliError(
          `add pwa: не удалось прочитать ${displayPath(path, context.cwd)}: ${errorMessage(error)}`,
        );
      }
    }
    let action: PwaFileAction;
    if (existing === undefined) action = 'create';
    else if (existing.equals(expected)) action = 'unchanged';
    else if (force) action = 'overwrite';
    else {
      action = 'conflict';
      conflictMessage ??= `файл уже существует и отличается: ${displayPath(path, context.cwd)}. Используйте --force, чтобы перезаписать.`;
    }
    planned.push({ relative, path, action, content });
  }

  const packagePlan = planPwaPackage(project.manifest, force);
  if (conflictMessage === undefined && packagePlan.conflicts.length > 0) {
    conflictMessage = `package.json: ${packagePlan.conflicts[0] ?? 'конфликт скрипта'}`;
  }
  if (conflictMessage !== undefined && !force && !dryRun) {
    throw new CliError(`add pwa: ${conflictMessage}`);
  }

  const appPath = join(project.dir, 'src', 'app.ts');
  let appAction: PwaAppAction = 'manual';
  let appReason = 'src/app.ts не найден';
  let appContent: string | undefined;
  const appNotes: string[] = [];
  if (await fileExists(appPath)) {
    const source = await readFile(appPath, 'utf8');
    // src/pwa.ts — файл самого рецепта: внутри registerPwa он объявляет
    // /offline, /sw.js и т.п., это не конфликт пользовательских маршрутов.
    const scan = await scanProjectRoutes(appPath, PWA_ROUTES, {
      ignore: [join(project.dir, 'src', 'pwa.ts')],
    });
    if (scan.found.length > 0) {
      throw new CliError(
        `add pwa: в src/app.ts или подключённых модулях уже объявлены маршруты ${scan.found.join(', ')} — ` +
          'PWA-модуль регистрирует их повторно. Удалите или переименуйте существующие маршруты и повторите команду.',
      );
    }
    if (scan.unresolved.length > 0) {
      appNotes.push(
        `не удалось проверить локальные модули: ${scan.unresolved.join(', ')} — ` +
          'если они регистрируют PWA-маршруты, приложение упадёт при старте',
      );
    }
    const patched = await patchAppRegistration(source, PWA_APP_REGISTRATION);
    if (patched.changed) {
      appAction = 'modify';
      appReason = patched.reason;
      appContent = patched.content;
    } else if (patched.mounted) {
      appAction = 'unchanged';
      appReason = patched.reason;
    } else {
      appReason = patched.reason;
    }
  }

  const nextSteps = ['npm install', 'npm run pwa:check'];

  if (dryRun) {
    if (context.io.json) {
      context.io.outJson({
        command: 'add',
        target: 'pwa',
        dryRun: true,
        files: planned.map((file) => ({ path: file.relative, action: file.action })),
        package: {
          changed: packagePlan.changed,
          actions: packagePlan.actions,
          conflicts: packagePlan.conflicts,
        },
        app: { path: 'src/app.ts', action: appAction, reason: appReason },
        notes: appNotes,
        next: nextSteps,
      });
    } else {
      for (const file of planned) {
        if (file.action === 'conflict') {
          context.io.out(`conflict ${file.relative} — would overwrite only with --force`);
        } else {
          context.io.out(
            `would ${file.action === 'create' ? 'create' : file.action === 'overwrite' ? 'overwrite' : 'keep'} ${file.relative}`,
          );
        }
      }
      for (const action of packagePlan.actions) context.io.out(`would ${action}`);
      for (const conflict of packagePlan.conflicts) {
        context.io.out(`conflict package.json: ${conflict}`);
      }
      if (appAction === 'modify') context.io.out(`would modify src/app.ts — ${appReason}`);
      else if (appAction === 'manual') context.io.out(`manual: src/app.ts — ${appReason}`);
      for (const note of appNotes) context.io.out(`note: ${note}`);
      context.io.out('would add pwa → manifest.webmanifest, sw.js, /offline, /icons/*');
    }
    return 0;
  }

  try {
    for (const file of planned) {
      if (file.action === 'unchanged') continue;
      await mkdir(dirname(file.path), { recursive: true });
      await writeFile(file.path, file.content);
    }
    if (packagePlan.changed && packagePlan.content !== undefined) {
      await writeFile(project.path, packagePlan.content, 'utf8');
    }
    if (appAction === 'modify' && appContent !== undefined) {
      await writeFile(appPath, appContent, 'utf8');
    }
  } catch (error) {
    throw new CliError(`add pwa: не удалось записать файлы: ${errorMessage(error)}`);
  }

  if (context.io.json) {
    context.io.outJson({
      command: 'add',
      target: 'pwa',
      dryRun: false,
      files: planned.map((file) => ({ path: file.relative, action: file.action })),
      package: {
        changed: packagePlan.changed,
        actions: packagePlan.actions,
        conflicts: packagePlan.conflicts,
      },
      app: { path: 'src/app.ts', action: appAction, reason: appReason },
      notes: appNotes,
      next: nextSteps,
    });
  } else {
    const changed =
      planned.some((file) => file.action !== 'unchanged') ||
      packagePlan.changed ||
      appAction === 'modify';
    if (changed) {
      context.io.out(
        `added pwa → ${displayPath(project.dir, context.cwd)}: src/pwa.ts, scripts/pwa-check.ts, pwa/offline.html, pwa/icons`,
      );
    } else {
      context.io.out(`pwa already configured → ${displayPath(project.dir, context.cwd)}`);
    }
    if (appAction === 'modify') context.io.out(`modified src/app.ts — ${appReason}`);
    else if (appAction === 'manual') context.io.out(`manual: src/app.ts — ${appReason}`);
    else context.io.out(`src/app.ts — ${appReason}`);
    for (const note of appNotes) context.io.out(`note: ${note}`);
    context.io.out('next: установите зависимости и выполните скрипт pwa:check');
    context.io.out(
      'html: <link rel="manifest" href="/manifest.webmanifest"> + <script src="/pwa-register.js" defer></script>',
    );
  }
  return 0;
}

async function runAddUi(context: CommandContext, project: ProjectManifest): Promise<number> {
  const webManifest = join(project.dir, 'web', 'package.json');
  if (!(await fileExists(webManifest))) {
    throw new CliError(
      'add ui: нет web/package.json — сначала выполните `angarika add render`',
      ExitCode.NoConfig,
    );
  }

  const force = context.options.force === true;
  const dryRun = context.options['dry-run'] === true;
  const plan: UiFilePlan[] = [];

  for (const [relative, content] of Object.entries(uiPackageFiles())) {
    const path = join(project.dir, relative);
    const exists = await fileExists(path);
    let action: UiFileAction;

    if (!exists) {
      action = 'create';
    } else if (force) {
      action = 'overwrite';
    } else {
      const current = await readFile(path, 'utf8');
      action = current === content ? 'unchanged' : 'conflict';
    }

    plan.push({ relative, path, action, content });
  }

  const conflicts = plan.filter((file) => file.action === 'conflict');
  const actions = plan.map((file) => ({
    path: displayPath(file.path, context.cwd),
    action: file.action,
  }));

  if (dryRun) {
    if (context.io.json) {
      context.io.outJson({ command: 'add', target: 'ui', dryRun: true, files: actions });
    } else {
      for (const action of actions) context.io.out(`would ${action.action} ${action.path}`);
      context.io.out('would add ui → web/src/components/ui');
    }
    return 0;
  }

  if (conflicts.length > 0) {
    throw new CliError(
      `add ui: файлы изменены вручную — ${conflicts
        .map((file) => displayPath(file.path, context.cwd))
        .join(', ')}. Используйте --force, чтобы перезаписать, или --dry-run, чтобы увидеть план.`,
    );
  }

  let written = 0;
  try {
    for (const file of plan) {
      if (file.action !== 'create' && file.action !== 'overwrite') continue;
      await mkdir(dirname(file.path), { recursive: true });
      await writeFile(file.path, file.content, 'utf8');
      written += 1;
    }
  } catch (error) {
    throw new CliError(`add ui: не удалось записать компоненты: ${errorMessage(error)}`);
  }

  const unchanged = plan.length - written;
  if (context.io.json) {
    context.io.outJson({ command: 'add', target: 'ui', dryRun: false, files: actions });
  } else if (written === 0) {
    context.io.out(`ui already up to date → ${displayPath(project.dir, context.cwd)}/web`);
  } else {
    context.io.out(
      `added ui → ${displayPath(project.dir, context.cwd)}/web/src/components/ui ` +
        `(${String(written)} файлов, ${String(unchanged)} без изменений)`,
    );
    context.io.out('next: импортируйте компоненты из web/src/components/ui');
  }

  return 0;
}

export function createAddCommand(): Command {
  return defineCommand({
    name: 'add',
    description:
      'Добавить интеграцию в проект: add render (web/ + Vite + React), add ui (shadcn-компоненты) или add pwa',
    args: [
      {
        name: 'target',
        description: 'Что добавить: render (web/), ui (компоненты) или pwa',
        required: true,
      },
      {
        name: 'framework',
        description: 'react — для совместимости с 2.0–2.1; Vue-адаптер удалён в 2.2',
        required: false,
      },
    ],
    run: async (context) => {
      const target = (context.args[0] ?? '').trim();

      if (target !== 'render' && target !== 'pwa' && target !== 'ui') {
        throw new UsageError(`add: неизвестная цель "${target}" — доступно: render, ui, pwa`);
      }
      const project = await findProjectManifest(context.cwd);

      if (project === null) {
        throw new CliError(
          `add: package.json не найден в ${context.cwd} и выше — команда работает в проекте Angarika`,
        );
      }

      if (target === 'pwa') return await runAddPwa(context, project);

      if (target === 'ui') return await runAddUi(context, project);

      const projectName =
        typeof project.manifest.name === 'string' && project.manifest.name.trim() !== ''
          ? project.manifest.name
          : 'angarika-app';
      // `add render react` — форма из документации 2.0–2.1; Vue-адаптер
      // удалён, поэтому второй аргумент принимаем только как 'react'.
      const frameworkArg = (context.args[1] ?? '').trim().toLowerCase();
      if (frameworkArg !== '' && frameworkArg !== 'react') {
        throw new UsageError(
          frameworkArg === 'vue'
            ? 'add render: Vue-адаптер удалён в 2.2 — UI строится на React'
            : `add render: неизвестный framework "${context.args[1] ?? ''}" — доступен только React`,
        );
      }

      const files = webPackageFiles({ projectName });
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
          context.io.out('would add render → web/');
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
          // В проектах, обновлённых с 2.0–2.1, мог остаться Vue-entry:
          // без удаления в web/ будут два entry-файла.
          for (const relative of legacyVueFiles()) {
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
          dryRun: false,
          files: planned.map((file) => ({
            path: displayPath(file.path, context.cwd),
            action: file.exists ? 'overwrite' : 'create',
          })),
        });
      } else {
        context.io.out(`added render → ${displayPath(project.dir, context.cwd)}/web`);
        context.io.out('next: cd web, установите зависимости и запустите dev');
        context.io.out('backend package.json не изменён: UI-зависимости живут в web/');
      }

      return 0;
    },
  });
}

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { CliError, ExitCode, errorMessage } from '../errors.js';
import {
  GENERATOR_SPECS,
  loadGenerator,
  resolveToJsonSchema,
  runGenerator,
  type GeneratedBundle,
  type GeneratorKind,
  type LoadedGenerator,
} from '../generators.js';
import { findProjectManifest } from '../project.js';
import { defineCommand, type Command, type CommandContext, type LoadedConfig } from '../types.js';
import { displayPath, isRecord } from '../util.js';
import { requireConfig } from './shared.js';

type GenerateMode = 'write' | 'check' | 'dry-run';

type FileStatus = 'created' | 'updated' | 'unchanged' | 'changed' | 'missing' | 'planned';

interface FileReport {
  readonly path: string;
  readonly status: FileStatus;
}

interface GenerateReport {
  readonly command: string;
  readonly generator: { readonly package: string; readonly version: string | null };
  readonly out: string;
  readonly mode: GenerateMode;
  readonly ok: boolean;
  readonly files: readonly FileReport[];
}

interface PlannedFile {
  readonly path: string;
  readonly content: string;
}

function isMissingFileError(error: unknown): boolean {
  return isRecord(error) && error.code === 'ENOENT';
}

async function readExisting(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (isMissingFileError(error)) return null;

    throw new CliError(
      `generate: не удалось прочитать ${path}: ${errorMessage(error)}`,
      ExitCode.Error,
    );
  }
}

function resolveOutPath(
  context: CommandContext,
  config: LoadedConfig,
  kind: GeneratorKind,
): string {
  const spec = GENERATOR_SPECS[kind];
  const option = context.options.out;
  if (typeof option === 'string' && option !== '') return resolve(context.cwd, option);

  const generators = config.config.generators;
  const configured =
    kind === 'client'
      ? generators?.clientOut
      : kind === 'openapi'
        ? generators?.openapiOut
        : generators?.mcpOut;

  if (configured !== undefined && configured !== '') return resolve(config.dir, configured);

  return resolve(config.dir, spec.defaultOut);
}

function plannedFiles(bundle: GeneratedBundle, outPath: string): PlannedFile[] {
  if (bundle.output === 'file') return [{ path: outPath, content: bundle.content }];

  return [...bundle.files.entries()].map(([name, content]) => ({
    path: join(outPath, name),
    content,
  }));
}

interface InspectedFile extends PlannedFile {
  readonly existing: string | null;
}

async function inspect(planned: readonly PlannedFile[]): Promise<InspectedFile[]> {
  const inspected: InspectedFile[] = [];

  for (const file of planned) {
    inspected.push({ ...file, existing: await readExisting(file.path) });
  }

  return inspected;
}

async function writeFiles(
  context: CommandContext,
  files: readonly InspectedFile[],
): Promise<FileReport[]> {
  const reports: FileReport[] = [];

  for (const file of files) {
    if (file.existing === file.content) {
      reports.push({ path: displayPath(file.path, context.cwd), status: 'unchanged' });
      continue;
    }

    try {
      await mkdir(dirname(file.path), { recursive: true });
      await writeFile(file.path, file.content, 'utf8');
    } catch (error) {
      throw new CliError(
        `generate: не удалось записать ${file.path}: ${errorMessage(error)}`,
        ExitCode.Error,
      );
    }

    reports.push({
      path: displayPath(file.path, context.cwd),
      status: file.existing === null ? 'created' : 'updated',
    });
  }

  return reports;
}

function collectMode(context: CommandContext, inspected: readonly InspectedFile[]): FileReport[] {
  const reports: FileReport[] = [];

  for (const file of inspected) {
    const display = displayPath(file.path, context.cwd);

    if (file.existing === null) {
      reports.push({ path: display, status: 'missing' });
    } else if (file.existing === file.content) {
      reports.push({ path: display, status: 'unchanged' });
    } else {
      reports.push({ path: display, status: 'changed' });
    }
  }

  return reports;
}

function dryRunMode(context: CommandContext, inspected: readonly InspectedFile[]): FileReport[] {
  return inspected.map((file) => ({
    path: displayPath(file.path, context.cwd),
    status: 'planned' as const,
  }));
}

function humanFileLines(
  context: CommandContext,
  inspected: readonly InspectedFile[],
  mode: GenerateMode,
): void {
  for (const file of inspected) {
    const display = displayPath(file.path, context.cwd);

    if (mode === 'check') {
      if (file.existing === null) context.io.out(`missing: ${display}`);
      else if (file.existing !== file.content) context.io.out(`changed: ${display}`);
      continue;
    }

    if (mode === 'dry-run') {
      const action =
        file.existing === null
          ? 'would create'
          : file.existing === file.content
            ? 'would keep'
            : 'would update';
      context.io.out(`${action}: ${display}`);
      continue;
    }

    if (file.existing === null) context.io.out(`created: ${display}`);
    else if (file.existing !== file.content) context.io.out(`updated: ${display}`);
  }
}

function buildReport(
  command: string,
  generator: LoadedGenerator,
  context: CommandContext,
  outPath: string,
  mode: GenerateMode,
  reports: readonly FileReport[],
): GenerateReport {
  const ok = mode !== 'check' || reports.every((report) => report.status === 'unchanged');

  return {
    command,
    generator: { package: generator.spec.packageName, version: generator.version },
    out: displayPath(outPath, context.cwd),
    mode,
    ok,
    files: reports,
  };
}

function summarize(reports: readonly FileReport[]): Record<FileStatus, number> {
  const summary: Record<FileStatus, number> = {
    created: 0,
    updated: 0,
    unchanged: 0,
    changed: 0,
    missing: 0,
    planned: 0,
  };

  for (const report of reports) summary[report.status] += 1;

  return summary;
}

export function createGenerateCommand(kind: GeneratorKind): Command {
  const spec = GENERATOR_SPECS[kind];
  const name = `generate:${kind}`;

  return defineCommand({
    name,
    description:
      kind === 'client'
        ? 'Сгенерировать типизированный клиент из IR (пакет проекта @angarika/client-generator)'
        : kind === 'openapi'
          ? 'Сгенерировать OpenAPI 3.1 из IR (пакет проекта @angarika/openapi)'
          : 'Сгенерировать MCP-инструменты из IR (пакет проекта @angarika/mcp)',
    requiresConfig: true,
    options: [
      {
        name: 'out',
        flags: ['--out'],
        type: 'string',
        description: `Куда писать (по умолчанию ${spec.defaultOut} от каталога конфига)`,
      },
      {
        name: 'check',
        flags: ['--check'],
        type: 'boolean',
        description: 'Перегенерировать в память и сравнить с файлами; расхождение — exit 1',
      },
    ],
    run: async (context) => {
      const config = requireConfig(context);
      const loaded = await context.loadApp();
      const routes = loaded.app.routes();
      const fromDirs = [config.dir, context.cwd];
      const generator = await loadGenerator(fromDirs, kind);
      const toJsonSchema = await resolveToJsonSchema(config.config, fromDirs, kind);
      const project = await findProjectManifest(config.dir);

      const bundle = runGenerator(generator, {
        routes,
        config: config.config,
        project,
        toJsonSchema,
      });

      const outPath = resolveOutPath(context, config, kind);
      const inspected = await inspect(plannedFiles(bundle, outPath));
      const check = context.options.check === true;
      const dryRun = !check && context.options['dry-run'] === true;
      const mode: GenerateMode = check ? 'check' : dryRun ? 'dry-run' : 'write';

      const reports =
        mode === 'write'
          ? await writeFiles(context, inspected)
          : mode === 'check'
            ? collectMode(context, inspected)
            : dryRunMode(context, inspected);

      const report = buildReport(name, generator, context, outPath, mode, reports);

      if (context.io.json) {
        context.io.outJson(report);
        return report.ok ? ExitCode.Ok : ExitCode.Error;
      }

      humanFileLines(context, inspected, mode);
      const summary = summarize(reports);

      if (mode === 'check') {
        if (report.ok) {
          context.io.out(`${name}: проверка пройдена, все файлы совпадают`);
          return ExitCode.Ok;
        }

        context.io.err(
          `${name}: проверка не прошла (${String(summary.changed)} изменено, ` +
            `${String(summary.missing)} отсутствует). Запустите без --check, чтобы обновить.`,
        );
        return ExitCode.Error;
      }

      if (mode === 'dry-run') {
        context.io.out(`${name}: --dry-run, файлов: ${String(reports.length)}`);
        return ExitCode.Ok;
      }

      context.io.out(
        `${name}: ${String(summary.created)} created, ${String(summary.updated)} updated, ` +
          `${String(summary.unchanged)} unchanged`,
      );
      return ExitCode.Ok;
    },
  });
}

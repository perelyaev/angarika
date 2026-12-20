import { afterEach, describe, expect, it } from 'vitest';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  createTempDir,
  FIXTURE_ZOD,
  pathExists,
  readFileIn,
  removeTempDirs,
  runIn,
  writeFakeApp,
  writeFileIn,
  writeFixturePackage,
  writeGeneratorProject,
  writeMjsConfig,
} from './helpers.js';

afterEach(removeTempDirs);

interface GenerateJsonReport {
  command: string;
  generator: { package: string; version: string | null };
  out: string;
  mode: 'write' | 'check' | 'dry-run';
  ok: boolean;
  files: { path: string; status: string }[];
}

function parseReport(stdout: string): GenerateJsonReport {
  return JSON.parse(stdout) as GenerateJsonReport;
}

async function writeZodFixture(directory: string): Promise<void> {
  const zodDir = join(directory, 'node_modules', 'zod');
  await writeFileIn(
    zodDir,
    'package.json',
    JSON.stringify({ name: 'zod', version: '4.9.9', main: 'index.cjs' }, null, 2),
  );
  await writeFileIn(zodDir, 'index.cjs', FIXTURE_ZOD);
}

describe('generate:client', () => {
  it('пишет каталог файлов по умолчанию и отдаёт JSON-отчёт', async () => {
    const directory = await createTempDir();
    await writeGeneratorProject(directory);

    const result = await runIn(directory, ['generate:client', '--json']);
    const report = parseReport(result.stdout);

    expect(result.code).toBe(0);
    expect(report.command).toBe('generate:client');
    expect(report.mode).toBe('write');
    expect(report.ok).toBe(true);
    expect(report.out).toBe('src/generated/client');
    expect(report.files.map((file) => file.path)).toEqual([
      'src/generated/client/client.ts',
      'src/generated/client/errors.ts',
      'src/generated/client/types.ts',
    ]);
    expect(report.files.every((file) => file.status === 'created')).toBe(true);

    expect(await readFileIn(directory, 'src/generated/client/client.ts')).toBe(
      '// client: 2 routes\n',
    );
    expect(await readFileIn(directory, 'src/generated/client/types.ts')).toBe('// types\n');
  });

  it('недопустимое имя файла от генератора — exit 3', async () => {
    const directory = await createTempDir();
    await writeGeneratorProject(directory);
    await writeFixturePackage(directory, '@angarika/client', {
      'index.mjs': "export function generateClient() { return { '../evil.ts': 'x' }; }\n",
    });

    const result = await runIn(directory, ['generate:client']);

    expect(result.code).toBe(3);
    expect(result.stderr).toContain('недопустимое имя файла');
  });
});

describe('generate:openapi', () => {
  it('пишет openapi.json с info из package.json проекта', async () => {
    const directory = await createTempDir();
    await writeGeneratorProject(directory);

    const result = await runIn(directory, ['generate:openapi']);
    const document = JSON.parse(await readFileIn(directory, 'openapi.json')) as {
      openapi: string;
      info: { title: string; version: string };
      paths: Record<string, { method: string }>;
    };

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('created: openapi.json');
    expect(document.openapi).toBe('3.1.0');
    expect(document.info).toEqual({ title: 'generated-app', version: '2.3.4' });
    expect(document.paths['/health']).toEqual({ method: 'GET' });
    expect(document.paths['/users']).toEqual({ method: 'POST' });
  });

  it('--out пишет в указанный файл', async () => {
    const directory = await createTempDir();
    await writeGeneratorProject(directory);

    const result = await runIn(directory, ['generate:openapi', '--out', 'artifacts/spec.json']);

    expect(result.code).toBe(0);
    expect(await pathExists(directory, 'artifacts/spec.json')).toBe(true);
    expect(await pathExists(directory, 'openapi.json')).toBe(false);
  });

  it('задаёт info генератора через конфиг', async () => {
    const directory = await createTempDir();
    await writeGeneratorProject(directory);
    await writeMjsConfig(
      directory,
      './src/app.mjs',
      ", generators: { openapi: { title: 'Custom API', version: '9.0.0', description: 'desc' } }",
    );

    const result = await runIn(directory, ['generate:openapi']);
    const document = JSON.parse(await readFileIn(directory, 'openapi.json')) as {
      info: { title: string; version: string; description?: string };
    };

    expect(result.code).toBe(0);
    expect(document.info).toEqual({ title: 'Custom API', version: '9.0.0', description: 'desc' });
  });

  it('детерминирован: два прогона дают идентичные байты', async () => {
    const directory = await createTempDir();
    await writeGeneratorProject(directory);

    await runIn(directory, ['generate:openapi']);
    const first = await readFileIn(directory, 'openapi.json');

    await runIn(directory, ['generate:openapi']);
    const second = await readFileIn(directory, 'openapi.json');

    expect(second).toBe(first);
    expect((await runIn(directory, ['generate:openapi', '--check'])).code).toBe(0);
  });

  it('--dry-run не пишет файл и показывает план', async () => {
    const directory = await createTempDir();
    await writeGeneratorProject(directory);

    const result = await runIn(directory, ['generate:openapi', '--dry-run', '--json']);
    const report = parseReport(result.stdout);

    expect(result.code).toBe(0);
    expect(report.mode).toBe('dry-run');
    expect(report.files).toEqual([{ path: 'openapi.json', status: 'planned' }]);
    expect(await pathExists(directory, 'openapi.json')).toBe(false);
  });

  it('--check: OK, changed и missing', async () => {
    const directory = await createTempDir();
    await writeGeneratorProject(directory);

    expect((await runIn(directory, ['generate:openapi'])).code).toBe(0);

    const clean = await runIn(directory, ['generate:openapi', '--check']);
    expect(clean.code).toBe(0);
    expect(clean.stdout).toContain('проверка пройдена');

    await writeFileIn(directory, 'openapi.json', '{"tampered":true}\n');
    const changed = await runIn(directory, ['generate:openapi', '--check']);
    expect(changed.code).toBe(1);
    expect(changed.stdout).toContain('changed: openapi.json');
    expect(changed.stderr).toContain('проверка не прошла');

    const changedJson = await runIn(directory, ['generate:openapi', '--check', '--json']);
    const report = parseReport(changedJson.stdout);
    expect(changedJson.code).toBe(1);
    expect(report.ok).toBe(false);
    expect(report.files).toEqual([{ path: 'openapi.json', status: 'changed' }]);

    const missing = await runIn(directory, ['generate:openapi', '--check']);
    expect(missing.code).toBe(1);
    expect(missing.stdout).toContain('changed: openapi.json');

    await rm(join(directory, 'openapi.json'));
    const removed = await runIn(directory, ['generate:openapi', '--check']);
    expect(removed.code).toBe(1);
    expect(removed.stdout).toContain('missing: openapi.json');
  });

  it('--check на отсутствующем файле — missing и exit 1', async () => {
    const directory = await createTempDir();
    await writeGeneratorProject(directory);

    const result = await runIn(directory, ['generate:openapi', '--check']);

    expect(result.code).toBe(1);
    expect(result.stdout).toContain('missing: openapi.json');
  });

  it('пакет-генератор не установлен — exit 3 с actionable-сообщением', async () => {
    const directory = await createTempDir();
    await writeMjsConfig(directory);
    await writeFakeApp(directory);

    const result = await runIn(directory, ['generate:openapi']);

    expect(result.code).toBe(3);
    expect(result.stderr).toContain('@angarika/openapi');
    expect(result.stderr).toContain('@angarika/openapi');
    expect(result.stderr).toContain('dev-зависимость проекта');
  });

  it('генератор упал — exit 3 с текстом ошибки', async () => {
    const directory = await createTempDir();
    await writeGeneratorProject(directory);
    await writeFixturePackage(directory, '@angarika/openapi', {
      'index.mjs': "export function generateOpenApi() { throw new Error('boom'); }\n",
    });

    const result = await runIn(directory, ['generate:openapi']);

    expect(result.code).toBe(3);
    expect(result.stderr).toContain('@angarika/openapi упал');
    expect(result.stderr).toContain('boom');
  });

  it('схемы без zod и без конвертера — exit 3 с подсказкой', async () => {
    const directory = await createTempDir();
    await writeGeneratorProject(directory, { withSchema: true });

    const result = await runIn(directory, ['generate:openapi']);

    expect(result.code).toBe(3);
    expect(result.stderr).toContain('zod');
    expect(result.stderr).toContain('generators.toJsonSchema');
  });

  it('конвертер zod из проекта используется для схем', async () => {
    const directory = await createTempDir();
    await writeGeneratorProject(directory, { withSchema: true });
    await writeZodFixture(directory);

    const result = await runIn(directory, ['generate:openapi']);
    const document = JSON.parse(await readFileIn(directory, 'openapi.json')) as {
      converted: { type: string; convertedFrom: string }[];
    };

    expect(result.code).toBe(0);
    expect(document.converted).toEqual([{ type: 'object', convertedFrom: 'users-body' }]);
  });

  it('конвертер из конфига имеет приоритет над zod', async () => {
    const directory = await createTempDir();
    await writeGeneratorProject(directory, { withSchema: true });
    await writeMjsConfig(
      directory,
      './src/app.mjs',
      ', generators: { toJsonSchema: (schema) => ({ type: "object", configured: schema.marker }) }',
    );

    const result = await runIn(directory, ['generate:openapi']);
    const document = JSON.parse(await readFileIn(directory, 'openapi.json')) as {
      converted: { configured: string }[];
    };

    expect(result.code).toBe(0);
    expect(document.converted).toEqual([{ type: 'object', configured: 'users-body' }]);
  });
});

describe('generate:mcp', () => {
  it('пишет mcp-tools.json и передаёт mutations из конфига', async () => {
    const directory = await createTempDir();
    await writeGeneratorProject(directory);
    await writeMjsConfig(directory, './src/app.mjs', ', generators: { mutations: true }');

    const result = await runIn(directory, ['generate:mcp']);
    const tools = JSON.parse(await readFileIn(directory, 'mcp-tools.json')) as {
      name: string;
      mutations: boolean;
    }[];

    expect(result.code).toBe(0);
    expect(tools).toEqual([
      { name: 'GET /health', mutations: true },
      { name: 'POST /users', mutations: true },
    ]);
  });

  it('по умолчанию mutations: false (только чтение)', async () => {
    const directory = await createTempDir();
    await writeGeneratorProject(directory);

    await runIn(directory, ['generate:mcp']);
    const tools = JSON.parse(await readFileIn(directory, 'mcp-tools.json')) as {
      mutations: boolean;
    }[];

    expect(tools.every((tool) => !tool.mutations)).toBe(true);
  });
});

describe('generate:*: каталоги из конфига', () => {
  it('clientOut/openapiOut/mcpOut переопределяют пути', async () => {
    const directory = await createTempDir();
    await writeGeneratorProject(directory);
    await writeMjsConfig(
      directory,
      './src/app.mjs',
      ', generators: { clientOut: "build/clients", openapiOut: "artifacts/api.json", mcpOut: "artifacts/tools.json" }',
    );

    expect((await runIn(directory, ['generate:client'])).code).toBe(0);
    expect((await runIn(directory, ['generate:openapi'])).code).toBe(0);
    expect((await runIn(directory, ['generate:mcp'])).code).toBe(0);

    expect(await pathExists(directory, 'build/clients/client.ts')).toBe(true);
    expect(await pathExists(directory, 'artifacts/api.json')).toBe(true);
    expect(await pathExists(directory, 'artifacts/tools.json')).toBe(true);
  });

  it('повторный запуск client не перезаписывает unchanged', async () => {
    const directory = await createTempDir();
    await writeGeneratorProject(directory);
    const first = await runIn(directory, ['generate:client']);
    const second = await runIn(directory, ['generate:client']);
    const jsonRun = await runIn(directory, ['generate:client', '--json']);
    const report = parseReport(jsonRun.stdout);

    expect(first.code).toBe(0);
    expect(second.code).toBe(0);
    expect(second.stdout).toContain('0 created, 0 updated, 3 unchanged');
    expect(report.files.every((file) => file.status === 'unchanged')).toBe(true);
  });

  it('generate:client --check проходит сразу после записи', async () => {
    const directory = await createTempDir();
    await writeGeneratorProject(directory);
    await runIn(directory, ['generate:client']);

    const result = await runIn(directory, ['generate:client', '--check']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('проверка пройдена');
  });
});

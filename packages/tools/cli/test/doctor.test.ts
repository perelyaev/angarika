import { afterEach, describe, expect, it } from 'vitest';
import {
  createTempDir,
  removeTempDirs,
  runIn,
  writeFakeApp,
  writeFileIn,
  writeHealthyProject,
  writeMjsConfig,
  FAKE_WS_APP,
} from './helpers.js';

afterEach(removeTempDirs);

interface DoctorPayload {
  checks: { id: string; status: 'pass' | 'warn' | 'fail'; detail: string }[];
  summary: { pass: number; warn: number; fail: number };
}

async function doctorJson(directory: string): Promise<{ code: number; payload: DoctorPayload }> {
  const result = await runIn(directory, ['doctor', '--json']);
  return { code: result.code, payload: JSON.parse(result.stdout) as DoctorPayload };
}

function checkOf(
  payload: DoctorPayload,
  id: string,
): { id: string; status: string; detail: string } {
  const check = payload.checks.find((item) => item.id === id);
  if (check === undefined) throw new Error(`нет проверки ${id}`);
  return check;
}

describe('doctor', () => {
  it('здоровый проект: 0 fail, все ключевые проверки pass', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);

    const { code, payload } = await doctorJson(directory);

    expect(code).toBe(0);
    expect(payload.summary.fail).toBe(0);
    expect(checkOf(payload, 'node').status).toBe('pass');
    expect(checkOf(payload, 'tsconfig').status).toBe('pass');
    expect(checkOf(payload, 'app').status).toBe('pass');
    expect(checkOf(payload, 'listen').status).toBe('pass');
    expect(checkOf(payload, 'websocket').status).toBe('pass');
    expect(checkOf(payload, 'generators').status).toBe('pass');
    expect(payload.checks.map((item) => item.id)).toEqual([
      'node',
      'tsconfig',
      'app',
      'listen',
      'packages',
      'websocket',
      'generators',
    ]);
  });

  it('печатает PASS/WARN/FAIL в stdout', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);

    const result = await runIn(directory, ['doctor']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('PASS node:');
    expect(result.stdout).toContain('PASS listen:');
    expect(result.stdout).toContain('0 fail');
  });

  it('tsconfig без strict — fail', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);
    await writeFileIn(
      directory,
      'tsconfig.json',
      '{\n  // strict выключен\n  "compilerOptions": { "strict": false },\n}\n',
    );

    const { code, payload } = await doctorJson(directory);

    expect(code).toBe(1);
    expect(checkOf(payload, 'tsconfig').status).toBe('fail');
    expect(checkOf(payload, 'tsconfig').detail).toContain('strict выключен');
  });

  it('top-level listen — fail и отказ app', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);
    await writeFakeApp(
      directory,
      'const app = { routes() { return []; } };\napp.listen(3000);\nexport { app };\n',
    );

    const { code, payload } = await doctorJson(directory);

    expect(code).toBe(1);
    expect(checkOf(payload, 'listen').status).toBe('fail');
    expect(checkOf(payload, 'app').status).toBe('fail');
  });

  it('WS-роуты без @angarika/websocket — fail', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);
    await writeFakeApp(directory, FAKE_WS_APP);

    const result = await runIn(directory, ['doctor']);
    const payload = JSON.parse(
      (await runIn(directory, ['doctor', '--json'])).stdout,
    ) as DoctorPayload;

    expect(result.code).toBe(1);
    expect(checkOf(payload, 'websocket').status).toBe('fail');
    expect(result.stdout).toContain('FAIL websocket:');
  });

  it('@angarika/websocket без WS-роутов — warn, exit 0', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);
    const packageJson = {
      name: 'fixture-app',
      private: true,
      type: 'module',
      engines: { node: '>=24' },
      dependencies: {
        '@angarika/core': '^1.0.1',
        '@angarika/node': '^1.0.1',
        '@angarika/websocket': '^1.0.1',
      },
    };
    await writeFileIn(directory, 'package.json', JSON.stringify(packageJson));

    const { code, payload } = await doctorJson(directory);

    expect(code).toBe(0);
    expect(checkOf(payload, 'websocket').status).toBe('warn');
  });

  it('разные версии @angarika/* — warn', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);
    const packageJson = {
      name: 'fixture-app',
      private: true,
      type: 'module',
      engines: { node: '>=24' },
      dependencies: {
        '@angarika/core': '^1.0.1',
        '@angarika/node': '^0.9.0',
      },
    };
    await writeFileIn(directory, 'package.json', JSON.stringify(packageJson));

    const { code, payload } = await doctorJson(directory);

    expect(code).toBe(0);
    expect(checkOf(payload, 'packages').status).toBe('warn');
    expect(checkOf(payload, 'packages').detail).toContain('расходятся');
  });

  it('установленная версия не удовлетворяет диапазону — warn', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);
    await writeFileIn(
      directory,
      'node_modules/@angarika/core/package.json',
      JSON.stringify({ name: '@angarika/core', version: '2.0.0' }),
    );

    const { payload } = await doctorJson(directory);

    expect(checkOf(payload, 'packages').status).toBe('warn');
    expect(checkOf(payload, 'packages').detail).toContain('установлен 2.0.0');
  });

  it('пакеты-генераторы в зависимостях — pass с подсказкой generate:*', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);
    const packageJson = {
      name: 'fixture-app',
      private: true,
      type: 'module',
      engines: { node: '>=24' },
      dependencies: {
        '@angarika/core': '^1.0.1',
        '@angarika/client-generator': '^1.0.1',
      },
    };
    await writeFileIn(directory, 'package.json', JSON.stringify(packageJson));

    const { payload } = await doctorJson(directory);

    expect(checkOf(payload, 'generators').status).toBe('pass');
    expect(checkOf(payload, 'generators').detail).toContain('angarika generate:*');
  });

  it('артефакты generated/ без пакета-генератора — warn', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);
    await writeFileIn(directory, 'src/generated/client/client.ts', '// stale\n');

    const { payload } = await doctorJson(directory);

    expect(checkOf(payload, 'generators').status).toBe('warn');
    expect(checkOf(payload, 'generators').detail).toContain('пакет-генератор не подключён');
  });

  it('doctor.ignore убирает проверку из отчёта', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);
    await writeMjsConfig(
      directory,
      './src/app.mjs',
      ", doctor: { ignore: ['websocket', 'generators'] }",
    );

    const { payload } = await doctorJson(directory);

    expect(payload.checks.map((item) => item.id)).not.toContain('websocket');
    expect(payload.checks.map((item) => item.id)).not.toContain('generators');
  });
});

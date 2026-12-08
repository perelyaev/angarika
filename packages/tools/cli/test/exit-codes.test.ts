import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  createTempDir,
  removeTempDirs,
  runIn,
  writeFakeApp,
  writeFileIn,
  writeMjsConfig,
} from './helpers.js';

const CLI_VERSION = (
  JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')) as {
    version: string;
  }
).version;

afterEach(removeTempDirs);

describe('exit codes', () => {
  it('help — 0', async () => {
    const directory = await createTempDir();

    const result = await runIn(directory, ['help']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Usage: angarika <command>');
    expect(result.stdout).toContain('route:list');
    expect(result.stdout).toContain('generate:client');
  });

  it('без команды печатает help и возвращает 0', async () => {
    const directory = await createTempDir();

    const result = await runIn(directory, []);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Commands:');
  });

  it('неизвестная команда — 2', async () => {
    const directory = await createTempDir();

    const result = await runIn(directory, ['nope']);

    expect(result.code).toBe(2);
    expect(result.stderr).toContain('неизвестная команда: nope');
  });

  it('route:list без конфига — 3', async () => {
    const directory = await createTempDir();

    const result = await runIn(directory, ['route:list']);

    expect(result.code).toBe(3);
    expect(result.stderr).toContain('angarika-конфиг не найден');
  });

  it('--json ошибка discovery — JSON в stderr с кодом 3', async () => {
    const directory = await createTempDir();

    const result = await runIn(directory, ['route:list', '--json']);
    const payload = JSON.parse(result.stderr) as { error: string; code: number };

    expect(result.code).toBe(3);
    expect(payload.code).toBe(3);
    expect(payload.error).toContain('angarika-конфиг не найден');
    expect(result.stdout).toBe('');
  });

  it('generate:* зарегистрированы как реальные команды, а не planned', async () => {
    const directory = await createTempDir();

    const help = await runIn(directory, ['help']);
    const result = await runIn(directory, ['generate:client']);

    expect(help.code).toBe(0);
    expect(help.stdout).toContain('generate:client');
    expect(help.stdout).not.toContain('(planned)');
    // Без конфига discovery завершается 3 раньше, чем резолв генератора.
    expect(result.code).toBe(3);
  });

  it('ошибка выполнения команды — 1', async () => {
    const directory = await createTempDir();
    await writeMjsConfig(directory);
    await writeFakeApp(directory, "throw new Error('boom');\n");

    const result = await runIn(directory, ['route:list']);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('boom');
  });

  it('битый app-модуль без routes — 1', async () => {
    const directory = await createTempDir();
    await writeMjsConfig(directory);
    await writeFakeApp(directory, 'export const app = { name: "no-routes" };\n');

    const result = await runIn(directory, ['route:list']);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('routes()');
  });

  it('прерванный сигнал — 130', async () => {
    const directory = await createTempDir();
    const controller = new AbortController();
    controller.abort();

    const result = await runIn(directory, ['help'], { signal: controller.signal });

    expect(result.code).toBe(130);
  });

  it('явный --config до команды работает', async () => {
    const directory = await createTempDir();
    await writeFakeApp(directory);
    await writeFileIn(directory, 'custom.config.mjs', "export default { app: './src/app.mjs' };\n");

    const result = await runIn(directory, ['--config', 'custom.config.mjs', 'route:list']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('/health');
  });

  it('--config после команды тоже применяется', async () => {
    const directory = await createTempDir();
    await writeFakeApp(directory);
    await writeFileIn(directory, 'custom.config.mjs', "export default { app: './src/app.mjs' };\n");

    const result = await runIn(directory, ['route:list', '--config', 'custom.config.mjs']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('/health');
  });

  it('--no-input/--yes/--no-color принимаются глобально', async () => {
    const directory = await createTempDir();

    const result = await runIn(directory, ['help', '--no-input', '--yes', '--no-color']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Usage: angarika <command>');
  });

  it('--version печатает версию и контракт-версию в about', async () => {
    const directory = await createTempDir();

    const version = await runIn(directory, ['--version']);
    const about = await runIn(directory, ['about', '--json']);
    const payload = JSON.parse(about.stdout) as { version: string; contractVersion: number };

    expect(version.code).toBe(0);
    expect(version.stdout).toContain(`@angarika/cli ${CLI_VERSION}`);
    expect(payload.contractVersion).toBe(1);
    expect(payload.version).toBe(CLI_VERSION);
  });
});

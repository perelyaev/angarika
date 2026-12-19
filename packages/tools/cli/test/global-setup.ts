import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI_DIR = fileURLToPath(new URL('..', import.meta.url));
const BACKEND_DIR = join(CLI_DIR, '..', '..', 'backend');
const TSC = join(CLI_DIR, 'node_modules', 'typescript', 'bin', 'tsc');

function build(directory: string): void {
  execFileSync(process.execPath, [TSC, '-p', 'tsconfig.build.json'], {
    cwd: directory,
    stdio: 'pipe',
  });
}

/**
 * Один раз перед всеми test-файлами: собранный bin CLI, реальные
 * пакеты-генераторы и SQLite-драйвер миграций. e2e тесты не собирают их
 * параллельно в воркерах.
 */
export function setup(): void {
  build(CLI_DIR);

  // sqlite зависит от migrations, queue и storage.
  for (const name of [
    'core',
    'openapi',
    'client',
    'mcp',
    'migrations',
    'storage',
    'queue',
    'sqlite',
  ]) {
    build(join(BACKEND_DIR, name));
  }
}

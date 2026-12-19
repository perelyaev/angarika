import { describe, expect, it, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../bin/create-angarika.js', import.meta.url));
const created: string[] = [];

function tempDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'create-angarika-'));
  created.push(directory);
  return directory;
}

afterEach(() => {
  for (const directory of created) rmSync(directory, { recursive: true, force: true });
  created.length = 0;
});

describe('create-angarika', () => {
  it('создаёт каркас и подставляет имя проекта', () => {
    const directory = tempDirectory();

    execFileSync(process.execPath, [bin, 'My App'], { cwd: directory });

    const target = join(directory, 'my-app');
    expect(existsSync(join(target, 'package.json'))).toBe(true);
    expect(existsSync(join(target, 'src', 'app.ts'))).toBe(true);
    expect(existsSync(join(target, 'src', 'server.ts'))).toBe(true);
    expect(existsSync(join(target, 'src', 'app.test.ts'))).toBe(true);
    expect(existsSync(join(target, 'angarika.config.ts'))).toBe(true);
    expect(existsSync(join(target, 'tsconfig.build.json'))).toBe(true);
    expect(existsSync(join(target, 'AGENTS.md'))).toBe(true);
    expect(existsSync(join(target, '.gitignore'))).toBe(true);
    expect(existsSync(join(target, 'gitignore'))).toBe(false);
    expect(existsSync(join(target, 'README.md'))).toBe(true);

    const packageJson = readFileSync(join(target, 'package.json'), 'utf8');
    expect(JSON.parse(packageJson)).toMatchObject({ name: 'my-app', private: true });
    expect(packageJson).toContain('"@angarika/cli"');
    expect(packageJson).not.toContain('{{version}}');
    expect(packageJson).toContain('"engines"');

    const app = readFileSync(join(target, 'src', 'app.ts'), 'utf8');
    expect(app).toContain("service: 'my-app'");
    expect(app).not.toContain('__NAME__');

    const readme = readFileSync(join(target, 'README.md'), 'utf8');
    expect(readme).toContain('# my-app');
  });

  it('недопустимое имя — ошибка, а не каркас с пустым именем', () => {
    const directory = tempDirectory();

    expect(() =>
      execFileSync(process.execPath, [bin, '!!!'], { cwd: directory, stdio: 'pipe' }),
    ).toThrow();
  });

  it('без имени — usage и код 1', () => {
    const directory = tempDirectory();

    expect(() =>
      execFileSync(process.execPath, [bin], { cwd: directory, stdio: 'pipe' }),
    ).toThrow();
  });
});

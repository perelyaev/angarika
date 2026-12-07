import { describe, expect, it } from 'vitest';
import { parseArgs } from '../src/parser.js';
import { UsageError } from '../src/errors.js';
import type { OptionSpec } from '../src/types.js';

const OPTIONS: readonly OptionSpec[] = [
  { name: 'json', flags: ['--json'], type: 'boolean', description: 'json' },
  { name: 'config', flags: ['--config'], type: 'string', description: 'config' },
  { name: 'dry-run', flags: ['--dry-run'], type: 'boolean', description: 'dry' },
  { name: 'force', flags: ['--force'], type: 'boolean', description: 'force' },
  { name: 'no-input', flags: ['--no-input'], type: 'boolean', description: 'no input' },
  { name: 'help', flags: ['--help', '-h'], type: 'boolean', description: 'help' },
  { name: 'count', flags: ['--count'], type: 'string', default: '5', description: 'count' },
  { name: 'token', flags: ['--token'], type: 'string', required: true, description: 'token' },
];

const ARGS = [
  { name: 'name', description: 'name', required: true },
  { name: 'rest', description: 'rest', variadic: true },
];

function expectUsage(run: () => unknown): void {
  expect(run).toThrow(UsageError);
}

describe('parseArgs', () => {
  it('читает значение флага отдельным токеном', () => {
    const parsed = parseArgs(['--token', 'abc', '--config', 'angarika.config.ts'], {
      options: OPTIONS,
      args: [],
    });

    expect(parsed.options.token).toBe('abc');
    expect(parsed.options.config).toBe('angarika.config.ts');
  });

  it('читает значение через --flag=value', () => {
    const parsed = parseArgs(['--token=abc', '--config=file.ts'], { options: OPTIONS, args: [] });

    expect(parsed.options.token).toBe('abc');
    expect(parsed.options.config).toBe('file.ts');
  });

  it('понимает boolean и --json=false', () => {
    expect(parseArgs(['--token', 't', '--json'], { options: OPTIONS, args: [] }).options.json).toBe(
      true,
    );
    expect(
      parseArgs(['--token', 't', '--json=false'], { options: OPTIONS, args: [] }).options.json,
    ).toBe(false);
  });

  it('--no-input — самостоятельный boolean, а не отрицание --input', () => {
    const parsed = parseArgs(['--token', 't', '--no-input'], { options: OPTIONS, args: [] });

    expect(parsed.options['no-input']).toBe(true);
  });

  it('собирает позиционные аргументы и уважает --', () => {
    const parsed = parseArgs(['--token', 't', 'make', '--json', '--', '--not-a-flag', 'x'], {
      options: OPTIONS,
      args: ARGS,
    });

    expect(parsed.positionals).toEqual(['make', '--not-a-flag', 'x']);
    expect(parsed.options.json).toBe(true);
  });

  it('неизвестный флаг — UsageError', () => {
    expectUsage(() => parseArgs(['--token', 't', '--bogus'], { options: OPTIONS, args: [] }));
  });

  it('флаг без значения — UsageError', () => {
    expectUsage(() => parseArgs(['--token'], { options: OPTIONS, args: [] }));
    expectUsage(() => parseArgs(['--token', '--json'], { options: OPTIONS, args: [] }));
  });

  it('подставляет default и требует required', () => {
    const parsed = parseArgs(['--token', 't'], { options: OPTIONS, args: [] });
    expect(parsed.options.count).toBe('5');

    expectUsage(() => parseArgs([], { options: OPTIONS, args: [] }));
  });

  it('валидирует позиционные аргументы', () => {
    expectUsage(() => parseArgs(['--token', 't'], { options: OPTIONS, args: ARGS }));

    const parsed = parseArgs(['--token', 't', 'name', 'a', 'b'], { options: OPTIONS, args: ARGS });
    expect(parsed.positionals).toEqual(['name', 'a', 'b']);
  });

  it('лишний позиционный аргумент — UsageError', () => {
    expectUsage(() =>
      parseArgs(['--token', 't', 'name', 'extra'], {
        options: OPTIONS,
        args: [{ name: 'name', description: 'name', required: true }],
      }),
    );
  });

  it('короткий флаг -h работает из declarations', () => {
    const parsed = parseArgs(['--token', 't', '-h'], { options: OPTIONS, args: [] });

    expect(parsed.options.help).toBe(true);
  });

  it('неизвестный короткий флаг — UsageError', () => {
    expectUsage(() => parseArgs(['-x'], { options: OPTIONS, args: [] }));
  });
});

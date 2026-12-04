import { sep } from 'node:path';
import { resolvePath } from '@angarika/backend-static';

/**
 * Фаззинг чистого резолвера статики (docs/fuzzing.md).
 *
 * Без I/O: тысячи путей в секунды. Симлинки сюда не входят — их закрывают
 * фиксированные тесты (файловая система фаззера не мутирует).
 *
 * Инварианты: не бросает; статус из {200, 400, 404}; при 200 путь внутри
 * realpath(root) — «никогда не отдаём за корнем» проверяется машиной.
 */

const ROOT = process.platform === 'win32' ? 'C:\\srv\\public' : '/srv/public';
const ITERATIONS = Number(process.env.FUZZ_ITERATIONS ?? 200_000);

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** Классы входов: кодировки, backslash, абсолютные пути, Windows-специфика. */
const SEEDS = [
  '',
  '/',
  'app.js',
  'nested/index.html',
  '../secret',
  '..%2Fsecret',
  '%2e%2e%2fsecret',
  '%2E%2E%2Fsecret',
  '%2e%2e%2f%2e%2e%2fetc%2fpasswd',
  '%252e%252e%252fsecret',
  '%252e%252e/%252e%252e/secret',
  '..\\secret',
  '%5c..%5csecret',
  'assets\\..\\secret',
  '//etc/passwd',
  '///etc/passwd',
  '/etc/passwd',
  'C:\\Windows\\win.ini',
  '\\\\server\\share\\x',
  'assets//..//secret',
  '....//....//secret',
  '.\\.\\secret',
  'secret.txt.',
  'secret.txt ',
  'CON',
  'NUL',
  'AUX',
  'x'.repeat(4096),
  'x'.repeat(5000),
  '%00',
  'a%00b',
  '..%00/secret',
  'юникод/путь',
  '%e2%82%ac',
  '%',
  '%zz',
  '%2',
];

const CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789%./\\_-+=~ %00\\';

function randomPath(random: () => number): string {
  const length = Math.floor(random() * 80);
  let result = '';

  for (let index = 0; index < length; index += 1) {
    result += CHARS.charAt(Math.floor(random() * CHARS.length));
  }

  return result;
}

let failures = 0;
let survived = 0;

function check(input: string): void {
  const result = resolvePath(ROOT, input);
  // Runtime-инвариант поверх типов: статус — только из закрытого множества.
  const status: number = result.status;

  if (status !== 200 && status !== 404 && status !== 400) {
    throw new Error(`недопустимый статус: ${String(status)}`);
  }

  if (result.status === 200 && !(result.path === ROOT || result.path.startsWith(ROOT + sep))) {
    throw new Error(`путь за корнем: ${result.path}`);
  }
}

const started = Date.now();

for (const seed of SEEDS) {
  try {
    check(seed);
    survived += 1;
  } catch (error) {
    failures += 1;
    console.error(`[FAIL] seed: ${error instanceof Error ? error.message : String(error)}`);
    console.error(`       input: ${JSON.stringify(seed.slice(0, 200))}`);
  }
}

console.log(`static seeds: ${String(survived)}/${String(SEEDS.length)} survived`);

const random = mulberry32(0xf00d);
let randomPassed = 0;

for (let index = 0; index < ITERATIONS; index += 1) {
  try {
    check(randomPath(random));
    randomPassed += 1;
  } catch (error) {
    failures += 1;
    console.error(`[FAIL] random: ${error instanceof Error ? error.message : String(error)}`);
    break;
  }
}

console.log(
  `random: ${String(randomPassed)}; seed survived ${String(survived)}; failures ${String(failures)}`,
);
console.log(`duration: ${String(Date.now() - started)} ms`);

if (failures > 0) process.exit(1);

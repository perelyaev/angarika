import { decodeBase64Url, encodeBase64Url } from '@angarika/backend-core';
import { verifyJwt } from '@angarika/backend-auth';
import { nodeCrypto } from '@angarika/backend-node';

/**
 * Пилотный фаззинг недоверенного входа (docs/fuzzing.md).
 *
 * Цель — наш код: base64url-декодер и JWT-verify. WS-фрейминг делает ws
 * (внешний пакет), своего парсера пока нет — фаззить его нашим харнессом
 * значило бы фаззить чужую библиотеку.
 *
 * Инварианты: не бросать, возвращать null/валидный результат, не раздувать
 * память сверх границы входа.
 */

const ITERATIONS = Number(process.env.FUZZ_ITERATIONS ?? 200_000);
const KEY = new TextEncoder().encode('0123456789abcdef0123456789abcdef');
const NOW = 1_700_000_000_000;

/** Детерминированный PRNG: фиксированный seed — воспроизводимые прогоны. */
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

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_=+/ \n\t.,:;';
const TOKEN_CHARS = `${BASE64_CHARS}"{}[]`;

function randomString(random: () => number, maxLength: number): string {
  const length = Math.floor(random() * (maxLength + 1));
  let result = '';

  for (let index = 0; index < length; index += 1) {
    result += BASE64_CHARS.charAt(Math.floor(random() * BASE64_CHARS.length));
  }

  return result;
}

function randomToken(random: () => number): string {
  const length = Math.floor(random() * 120);
  let result = '';

  for (let index = 0; index < length; index += 1) {
    result += TOKEN_CHARS.charAt(Math.floor(random() * TOKEN_CHARS.length));
  }

  return result;
}

// --- инварианты -------------------------------------------------------------

function checkBase64(input: string): void {
  const output = decodeBase64Url(input);

  if (output === null) return;

  // Декодирование не может дать больше байт, чем позволяет вход.
  const bound = Math.ceil((input.length * 3) / 4) + 1;
  if (output.byteLength > bound) {
    throw new Error(
      `base64: ${String(output.byteLength)} байт из ${String(input.length)} символов`,
    );
  }

  // Каноническое представление: encode(decode(x)) должно быть самим input
  // для валидного base64url (без padding, без остатков).
  const roundtrip = encodeBase64Url(output);
  if (roundtrip !== input) {
    throw new Error(`base64: неканонический вход прошёл: ${JSON.stringify(input)}`);
  }
}

function checkJwt(token: unknown): void {
  const principal = verifyJwt(token, KEY, nodeCrypto, { now: NOW });

  if (principal === null) return;

  if (typeof principal.id !== 'string' || principal.id.length === 0) {
    throw new Error('jwt: principal без id');
  }

  if (principal.roles !== undefined && !principal.roles.every((role) => typeof role === 'string')) {
    throw new Error('jwt: роли не массив строк');
  }
}

// --- seed-корпус ------------------------------------------------------------

function seedBase64(): string[] {
  return [
    '',
    'a',
    'aa',
    'aaa',
    'aaaa',
    'a=',
    'a==',
    'a+',
    'a/',
    'a b',
    'a\nb',
    'АБВ',
    'AA',
    'AB',
    'AC',
    'AAB',
    'AAA',
    '====',
    '____',
    '////',
    '-',
    '_',
    'A'.repeat(100_000),
  ];
}

function seedJwt(): string[] {
  const segment = (value: unknown): string =>
    encodeBase64Url(new TextEncoder().encode(JSON.stringify(value)));

  const exp = Math.floor(NOW / 1000) + 60;
  const payload = { sub: 'u1', roles: ['admin'], exp };

  const signed = (header: unknown, body: unknown): string => {
    const head = segment(header);
    const data = segment(body);
    const signature = nodeCrypto.sign(new TextEncoder().encode(`${head}.${data}`), KEY);
    return `${head}.${data}.${encodeBase64Url(signature)}`;
  };

  const tokens = [
    '',
    '.',
    '..',
    'a.b',
    'a.b.c',
    'a.b.c.d',
    ' ',
    'a b.c d',
    `${segment({ alg: 'HS256' })}.${segment(payload)}.`,
    forgedAlgNone(segment, payload),
    forgedAlgConfusion(segment, payload),
    signed({ alg: 'HS256', typ: 'JWT' }, { ...payload, exp: String(exp) }),
    signed({ alg: 'HS256', typ: 'JWT' }, { ...payload, exp: Number.MAX_VALUE }),
    signed({ alg: 'HS256', typ: 'JWT' }, { sub: 'u1', roles: ['admin', 42], exp }),
    signed({ alg: 'HS256', typ: 'JWT' }, { sub: 'u1', exp: exp - 3600 }),
  ];

  return tokens;
}

function forgedAlgNone(
  segment: (value: unknown) => string,
  payload: Record<string, unknown>,
): string {
  return `${segment({ alg: 'none' })}.${segment(payload)}.`;
}

function forgedAlgConfusion(
  segment: (value: unknown) => string,
  payload: Record<string, unknown>,
): string {
  return `${segment({ alg: 'HS512' })}.${segment(payload)}.`;
}

// --- запуск ----------------------------------------------------------------

let failures = 0;
let survived = 0;

function runSeeds(name: string, seeds: string[], check: (input: string) => void): void {
  let passed = 0;

  for (const seed of seeds) {
    try {
      check(seed);
      passed += 1;
    } catch (error) {
      failures += 1;
      console.error(`[FAIL] ${name}: ${error instanceof Error ? error.message : String(error)}`);
      console.error(`       input: ${JSON.stringify(seed.slice(0, 200))}`);
    }
  }

  survived += passed;
  console.log(`${name}: ${String(passed)}/${String(seeds.length)} seeds survived`);
}

const started = Date.now();
const random = mulberry32(0x5eed);

runSeeds('base64url seeds', seedBase64(), checkBase64);
runSeeds('jwt seeds', seedJwt(), (seed) => {
  checkJwt(seed);
});

let base64Random = 0;
let jwtRandom = 0;

for (let index = 0; index < ITERATIONS; index += 1) {
  try {
    checkBase64(randomString(random, 64));
    base64Random += 1;
  } catch (error) {
    failures += 1;
    console.error(
      `[FAIL] base64 random: ${error instanceof Error ? error.message : String(error)}`,
    );
    break;
  }
}

for (let index = 0; index < ITERATIONS / 2; index += 1) {
  try {
    checkJwt(randomToken(random));
    jwtRandom += 1;
  } catch (error) {
    failures += 1;
    console.error(`[FAIL] jwt random: ${error instanceof Error ? error.message : String(error)}`);
    break;
  }
}

console.log(
  `random: base64 ${String(base64Random)}, jwt ${String(jwtRandom)}; ` +
    `seed survived ${String(survived)}; failures ${String(failures)}`,
);
console.log(`duration: ${String(Date.now() - started)} ms`);

if (failures > 0) process.exit(1);

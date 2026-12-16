import { performance } from 'node:perf_hooks';

const section = `${'Поиск по документации: очереди, маршруты, страницы. '.repeat(10)}`.slice(
  0,
  600,
);

function whole(value) {
  return value.normalize('NFKC').toLowerCase();
}

function perChar(value) {
  return [...value]
    .map((char) => char.normalize('NFKC'))
    .join('')
    .toLowerCase();
}

function measure(label, fn, iterations = 20_000) {
  for (let i = 0; i < 1_000; i += 1) fn(section);
  const started = performance.now();
  for (let i = 0; i < iterations; i += 1) fn(section);
  const elapsed = performance.now() - started;
  console.log(`${label}: ${(elapsed / iterations).toFixed(4)} ms/op`);
}

measure('whole NFKC', whole);
measure('per-char NFKC', perChar);

const decomposed = 'и\u0306';
console.log('whole finds decomposed й:', whole(decomposed).includes('й'));
console.log('per-char finds decomposed й:', perChar(decomposed).includes('й'));

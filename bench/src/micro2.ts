/**
 * Сколько стоят по отдельности конструкторы Fetch API.
 * Нужно, чтобы понять: «new Request медленный» — это про сам конструктор
 * или про то, как мы его используем в сервере.
 */

const N = 200_000;

function bench(name: string, call: () => unknown): void {
  for (let i = 0; i < 20_000; i += 1) call();

  const started = performance.now();
  for (let i = 0; i < N; i += 1) call();
  const micros = ((performance.now() - started) / N) * 1000;

  console.log(`${name.padEnd(38)} ${micros.toFixed(3).padStart(8)} мкс`);
}

const URL_STR = 'http://localhost/json';

bench('new URL', () => new URL(URL_STR));

bench('new Headers + 8 set', () => {
  const headers = new Headers();
  for (let i = 0; i < 8; i += 1) headers.set(`x-head-${String(i)}`, 'value');
  return headers;
});

bench('new Request(url)', () => new Request(URL_STR));

bench('new Request(url, {method})', () => new Request(URL_STR, { method: 'GET' }));

const headers = new Headers();
headers.set('host', 'localhost');
headers.set('connection', 'keep-alive');

bench(
  'new Request(url, {method, headers})',
  () => new Request(URL_STR, { method: 'GET', headers }),
);

bench(
  'new Request(url, {..., duplex})',
  () => new Request(URL_STR, { method: 'GET', headers, duplex: 'half' }),
);

bench('new Response("{}")', () => new Response('{"ok":true}'));

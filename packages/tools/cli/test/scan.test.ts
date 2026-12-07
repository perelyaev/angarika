import { describe, expect, it } from 'vitest';
import { findTopLevelServerStart } from '../src/scan.js';

describe('findTopLevelServerStart', () => {
  it('находит app.listen на верхнем уровне', () => {
    const source = 'const app = {};\napp.listen(3000);\n';

    expect(findTopLevelServerStart(source)).toEqual({ kind: 'listen', line: 2 });
  });

  it('не считает listen внутри функции запуском на верхнем уровне', () => {
    const source = [
      'const app = {};',
      'async function main() {',
      '  app.listen(3000);',
      '}',
      'await main();',
      '',
    ].join('\n');

    expect(findTopLevelServerStart(source)).toBeNull();
  });

  it('игнорирует комментарии и строки', () => {
    const source = [
      '// app.listen(1)',
      'const text = "app.listen(2)";',
      'const template = `app.listen(3)`;',
      '/* app.listen(4) */',
      'const app = {};',
    ].join('\n');

    expect(findTopLevelServerStart(source)).toBeNull();
  });

  it('находит serve из @angarika/node на верхнем уровне', () => {
    const source = [
      "import { serve } from '@angarika/node';",
      'const app = {};',
      'const handle = serve(app, { port: 3000 });',
    ].join('\n');

    expect(findTopLevelServerStart(source)).toEqual({ kind: 'serve', line: 3 });
  });

  it('не считает локальный serve без импорта из @angarika/node', () => {
    const source = ['const app = {};', 'serve(app);'].join('\n');

    expect(findTopLevelServerStart(source)).toBeNull();
  });

  it('видит listen после блока верхнего уровня', () => {
    const source = [
      'const app = {};',
      'if (process.env.NODE_ENV === "production") {',
      '  // блок на верхнем уровне — вызов внутри него уже не top-level',
      '  app.listen(3000);',
      '}',
    ].join('\n');

    expect(findTopLevelServerStart(source)).toBeNull();
  });
});

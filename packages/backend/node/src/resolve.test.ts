import { describe, expect, it } from 'vitest';
import { join, sep } from 'node:path';
import { resolvePath } from './resolve.js';

const root = process.platform === 'win32' ? 'C:\\srv\\public' : '/srv/public';

describe('resolvePath (чистый резолв)', () => {
  it('обычный путь остаётся внутри корня', () => {
    expect(resolvePath(root, 'nested/app.js')).toEqual({
      status: 200,
      path: join(root, 'nested', 'app.js'),
    });
  });

  it('пустой путь — корень', () => {
    expect(resolvePath(root, '')).toEqual({ status: 200, path: root });
  });

  it('.. и закодированные .. — 404', () => {
    expect(resolvePath(root, '../secret').status).toBe(404);
    expect(resolvePath(root, '%2e%2e/secret').status).toBe(404);
    expect(resolvePath(root, '..%2Fsecret').status).toBe(404);
  });

  it('двойное кодирование не выходит за корень', () => {
    const result = resolvePath(root, '%252e%252e%252fsecret');

    expect(result.status).toBe(200);
    if (result.status === 200) {
      expect(result.path === root || result.path.startsWith(root + sep)).toBe(true);
    }
  });

  it('null-байт — 404', () => {
    expect(resolvePath(root, 'app.js%00.txt').status).toBe(404);
  });

  it('backslash-ветки на Windows — 404', () => {
    if (process.platform !== 'win32') return;

    expect(resolvePath(root, '..\\secret').status).toBe(404);
    expect(resolvePath(root, '%5c..%5csecret').status).toBe(404);
  });

  it('невалидное percent-кодирование — 404', () => {
    expect(resolvePath(root, '%zz').status).toBe(404);
  });
});

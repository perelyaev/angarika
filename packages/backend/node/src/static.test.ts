import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '@angarika/core';
import { serveStatic } from './static.js';

let base: string;
let root: string;
let outside: string;

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), 'angarika-static-'));
  root = join(base, 'public');
  outside = join(base, 'secret.txt');

  await mkdir(root);
  await mkdir(join(root, 'nested'));

  await writeFile(outside, 'secret');
  await writeFile(join(root, 'index.html'), '<h1>index</h1>');
  await writeFile(join(root, 'app.js'), 'console.log(1);');
  await writeFile(join(root, 'data.json'), '{"a":1}');
  await writeFile(join(root, 'style.css'), 'body{}');
  await writeFile(join(root, 'blob.bin'), new Uint8Array([1, 2, 3]));
  await writeFile(join(root, 'range.txt'), '0123456789');
  await writeFile(join(root, 'nested', 'index.html'), 'nested');
});

afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

interface ServeOptions {
  spa?: boolean;
  cacheControl?: string;
  allowDotfiles?: readonly string[];
}

function makeApp(options: ServeOptions = {}) {
  return createApp().get('/assets/*', serveStatic({ root, ...options }));
}

async function get(
  path: string,
  init?: RequestInit,
  options: ServeOptions = {},
): Promise<Response> {
  return makeApp(options).fetch(new Request(`http://localhost${path}`, init));
}

describe('serveStatic', () => {
  it('отдаёт файл с MIME, ETag и no-cache по умолчанию', async () => {
    const response = await get('/assets/app.js');

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('console.log(1);');
    expect(response.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('no-cache');
    expect(response.headers.get('etag')).toMatch(/^W\/"/u);
  });

  it('304 при совпадении If-None-Match', async () => {
    const first = await get('/assets/app.js');
    const etag = first.headers.get('etag');
    if (etag === null) throw new Error('нет ETag');

    const second = await get('/assets/app.js', { headers: { 'if-none-match': etag } });

    expect(second.status).toBe(304);
    expect(await second.text()).toBe('');
  });

  it('304 по списку If-None-Match и weak-сравнению', async () => {
    const first = await get('/assets/app.js');
    const etag = first.headers.get('etag');
    if (etag === null) throw new Error('нет ETag');

    const strong = etag.replace(/^W\//u, '');
    const listed = await get('/assets/app.js', {
      headers: { 'if-none-match': `W/"other", ${strong}` },
    });

    expect(listed.status).toBe(304);
  });

  it('HEAD отдаёт заголовки без тела', async () => {
    const response = await get('/assets/app.js', { method: 'HEAD' });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-length')).toBe('15');
    expect(await response.text()).toBe('');
  });

  it('директория отдаёт index.html, листинга нет', async () => {
    const response = await get('/assets');

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('<h1>index</h1>');
  });

  it('несуществующий файл — 404 с кодом not_found', async () => {
    const response = await get('/assets/missing.txt');

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ ok: false, code: 'not_found' });
  });

  it('spa: true отдаёт index.html на несуществующий путь', async () => {
    const response = await get('/assets/missing/route', undefined, { spa: true });

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('<h1>index</h1>');
  });

  it('spa выключен — честный 404', async () => {
    const response = await get('/assets/missing/route');

    expect(response.status).toBe(404);
  });

  it('traversal: закодированные .. не выходят за корень', async () => {
    for (const path of [
      '/assets/%2e%2e/secret.txt',
      '/assets/..%2Fsecret.txt',
      '/assets/%2F..%2Fsecret.txt',
      '/assets/..%5Csecret.txt',
    ]) {
      const response = await get(path);
      expect(response.status, path).toBe(404);
    }
  });

  it('traversal: null-байт — 404', async () => {
    const response = await get('/assets/app.js%00.txt');

    expect(response.status).toBe(404);
  });

  it('MIME: json, css, неизвестное расширение', async () => {
    const json = await get('/assets/data.json');
    const css = await get('/assets/style.css');
    const bin = await get('/assets/blob.bin');

    expect(json.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(css.headers.get('content-type')).toBe('text/css; charset=utf-8');
    expect(bin.headers.get('content-type')).toBe('application/octet-stream');
  });

  it('cacheControl переопределяется опцией', async () => {
    const response = await get('/assets/app.js', undefined, {
      cacheControl: 'public, max-age=31536000, immutable',
    });

    expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
  });

  it('конкретный маршрут выигрывает у wildcard', async () => {
    const app = createApp()
      .get('/assets/manifest.json', () => ({ ok: true }))
      .get('/assets/*', serveStatic({ root }));

    const response = await app.fetch(new Request('http://localhost/assets/manifest.json'));

    expect(await response.json()).toEqual({ ok: true });
  });

  it('Range: один диапазон → 206 с content-range', async () => {
    const response = await get('/assets/range.txt', { headers: { range: 'bytes=2-5' } });

    expect(response.status).toBe(206);
    expect(await response.text()).toBe('2345');
    expect(response.headers.get('content-range')).toBe('bytes 2-5/10');
    expect(response.headers.get('content-length')).toBe('4');
    expect(response.headers.get('accept-ranges')).toBe('bytes');
  });

  it('Range: suffix и усечение end за границей файла', async () => {
    const suffix = await get('/assets/range.txt', { headers: { range: 'bytes=-3' } });
    expect(suffix.status).toBe(206);
    expect(await suffix.text()).toBe('789');
    expect(suffix.headers.get('content-range')).toBe('bytes 7-9/10');

    const truncated = await get('/assets/range.txt', { headers: { range: 'bytes=7-99' } });
    expect(truncated.status).toBe(206);
    expect(await truncated.text()).toBe('789');
    expect(truncated.headers.get('content-range')).toBe('bytes 7-9/10');
  });

  it('Range: начало за границей → 416', async () => {
    const response = await get('/assets/range.txt', { headers: { range: 'bytes=99-' } });

    expect(response.status).toBe(416);
    expect(response.headers.get('content-range')).toBe('bytes */10');
    expect(await response.text()).toBe('');
  });

  it('Range: несколько диапазонов отклоняем целиком (200)', async () => {
    const response = await get('/assets/range.txt', {
      headers: { range: 'bytes=0-1,4-5' },
    });

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('0123456789');
    expect(response.headers.get('accept-ranges')).toBe('bytes');
  });

  it('Range на HEAD: 206 без тела', async () => {
    const response = await get('/assets/range.txt', {
      method: 'HEAD',
      headers: { range: 'bytes=2-5' },
    });

    expect(response.status).toBe(206);
    expect(response.headers.get('content-length')).toBe('4');
    expect(await response.text()).toBe('');
  });

  it('обычный 200 объявляет accept-ranges: bytes', async () => {
    const response = await get('/assets/range.txt');

    expect(response.status).toBe(200);
    expect(response.headers.get('accept-ranges')).toBe('bytes');
  });

  it('удалённый файл — 404, а не закешированный ответ', async () => {
    const path = join(root, 'temporary.txt');
    await writeFile(path, 'temporary');

    expect((await get('/assets/temporary.txt')).status).toBe(200);
    await rm(path, { force: true });

    expect((await get('/assets/temporary.txt')).status).toBe(404);
  });

  it('симлинк наружу корня — 404', async () => {
    const link = join(root, 'link.txt');

    try {
      await symlink(outside, link, 'file');
    } catch {
      // Windows без прав на симлинки: сценарий непроверяем здесь.
      return;
    }

    try {
      const response = await get('/assets/link.txt');
      expect(response.status).toBe(404);
    } finally {
      await rm(link, { force: true });
    }
  });

  it('dotfile (.env) не отдаётся', async () => {
    const path = join(root, '.env');
    await writeFile(path, 'SECRET=1');

    try {
      const response = await get('/assets/.env');

      expect(response.status).toBe(404);
    } finally {
      await rm(path, { force: true });
    }
  });

  it('файл во вложенном dot-каталоге не отдаётся', async () => {
    const dir = join(root, '.git');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'config'), 'secret');

    try {
      expect((await get('/assets/.git/config')).status).toBe(404);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('.well-known разрешён по умолчанию', async () => {
    const dir = join(root, '.well-known');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'security.txt'), 'ok');

    try {
      const response = await get('/assets/.well-known/security.txt');

      expect(response.status).toBe(200);
      expect(await response.text()).toBe('ok');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('allowDotfiles расширяет список разрешённых имён', async () => {
    const path = join(root, '.hidden');
    await writeFile(path, 'visible');

    try {
      expect((await get('/assets/.hidden')).status).toBe(404);
      const allowed = await get('/assets/.hidden', undefined, { allowDotfiles: ['.hidden'] });

      expect(allowed.status).toBe(200);
      expect(await allowed.text()).toBe('visible');
    } finally {
      await rm(path, { force: true });
    }
  });

  it('симлинк index.html на собственный каталог — 404, без зацикливания', async () => {
    const dir = join(root, 'cycle');
    await mkdir(dir, { recursive: true });

    try {
      await symlink(dir, join(dir, 'index.html'), 'dir');
    } catch {
      // Windows без прав на симлинки: сценарий непроверяем здесь.
      return;
    }

    try {
      expect((await get('/assets/cycle')).status).toBe(404);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

import { createPageHandler } from '../dist/index.js';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const app = join(root, 'app');
const buildDir = join(root, 'pages');
const publicDir = join(root, 'public');
const pages = [
  { route: '/', file: 'app/page.tsx' },
  { route: '/other', file: 'app/other/page.tsx' },
];
const handler = createPageHandler({
  root: app,
  buildDir,
  pages,
  rsc: true,
  rscSkipRootLayout: true,
});

const types = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css' };
const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1:3210');
  if (url.pathname.startsWith('/client/') || url.pathname === '/entry.js' || url.pathname.includes('chunk-') || url.pathname.includes('client.browser-')) {
    try {
      const body = await readFile(join(publicDir, url.pathname));
      res.writeHead(200, { 'content-type': types[extname(url.pathname)] ?? 'text/plain' });
      res.end(body);
      return;
    } catch {
      res.writeHead(404); res.end('not found'); return;
    }
  }
  const response = await handler(new Request(`http://127.0.0.1:3210${req.url}`, {
    method: req.method,
    headers: req.headers,
  }));
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
});
server.listen(3210, '127.0.0.1', () => console.log('rsc e2e server 3210'));

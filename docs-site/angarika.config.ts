import { defineConfig } from '@angarika/cli';

/**
 * docs-site — не API-приложение: config нужен CLI для discovery `app/`.
 * `pages:build` сканирует `app/`, а `server.ts` запускается отдельно.
 */
export default defineConfig({ app: './server.ts' });

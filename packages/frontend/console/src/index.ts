import { fileURLToPath } from 'node:url';

/** Абсолютный путь к готовому статическому SPA для serveStatic/nginx. */
export const CONSOLE_ASSETS_DIR = fileURLToPath(new URL('./assets/', import.meta.url));

/** Файлы, которые обязана содержать сборка консоли. */
export const CONSOLE_ASSET_FILES = ['index.html', 'app.js', 'app.css'] as const;

export const VERSION = '0.1.0';

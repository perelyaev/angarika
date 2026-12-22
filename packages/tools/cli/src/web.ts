/**
 * Шаблоны web-пакета для `angarika add render`.
 *
 * Backend остаётся backend-only: фронтенд живёт отдельным npm-пакетом `web/`
 * со своими зависимостями. React не попадает в package.json бэкенда — это и
 * есть гарантия, что бэкенд не тянет UI-рантайм.
 */

/** Порт backend'а по умолчанию (serve() в @angarika/node). */
export const DEFAULT_BACKEND_PORT = 3000;

export interface WebTemplateOptions {
  /** Имя проекта бэкенда: из него получается имя пакета `<name>-web`. */
  readonly projectName: string;
}

/** Имя web-пакета: scope родителя отбрасывается, всё остальное санируется. */
export function webPackageName(projectName: string): string {
  const base = projectName.split('/').at(-1) ?? projectName;
  const clean = base
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/gu, '-')
    .replace(/^-+|-+$/gu, '');

  return `${clean === '' ? 'angarika' : clean}-web`;
}

/**
 * Entry-файлы Vue-шаблона из линий <=2.1. При `add render --force` их надо
 * удалить, иначе в web/ останутся два entry-файла и сборка станет
 * неоднозначной.
 */
export function legacyVueFiles(): readonly string[] {
  return ['web/src/App.vue', 'web/src/main.ts', 'web/src/env.d.ts'];
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function packageManifest(options: WebTemplateOptions): string {
  return json({
    name: webPackageName(options.projectName),
    private: true,
    version: '0.1.0',
    type: 'module',
    scripts: {
      dev: 'vite',
      build: 'vite build',
      preview: 'vite preview',
      typecheck: 'tsc --noEmit',
    },
    dependencies: {
      '@angarika/react': '^2.0.0',
      react: '^19.0.0',
      'react-dom': '^19.0.0',
    },
    devDependencies: {
      '@types/react': '^19.0.0',
      '@types/react-dom': '^19.0.0',
      '@vitejs/plugin-react': '^4.3.4',
      typescript: '5.9.3',
      vite: '^6.0.0',
    },
  });
}

function clientPlaceholder(): string {
  return `/**
 * Плейсхолдер клиента Angarika.
 *
 * Настоящий типизированный клиент генерируется из IR сервера
 * (\`@angarika/client\`) и кладётся в \`src/api/generated\`.
 * Пока используйте request-хелпер ниже: он уже принимает AbortSignal,
 * поэтому useQuery/useMutation отменяют запрос корректно.
 */

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('accept', 'application/json');

  const response = await fetch(\`/api\${path}\`, { ...init, headers });
  const text = await response.text();

  if (!response.ok) {
    throw new ApiError(response.status, text === '' ? response.statusText : text);
  }

  return (text === '' ? undefined : JSON.parse(text)) as T;
}

export interface HealthResponse {
  readonly ok: boolean;
  readonly service?: string;
}

/** Минимальный контракт: замените методами из сгенерированного клиента. */
export const client = {
  health(signal?: AbortSignal): Promise<HealthResponse> {
    return apiRequest<HealthResponse>('/', signal === undefined ? {} : { signal });
  },
};
`;
}

function viteConfig(): string {
  return `import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      // /api/* → backend без CORS: один origin в браузере, прокси в dev.
      '/api': {
        target: 'http://127.0.0.1:${String(DEFAULT_BACKEND_PORT)}',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\\/api/u, ''),
      },
    },
  },
});
`;
}

function indexHtml(options: WebTemplateOptions): string {
  return `<!doctype html>
<html lang="ru">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${options.projectName}</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
`;
}

function reactSources(projectName: string): Record<string, string> {
  return {
    'web/src/main.tsx': `import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AngarikaProvider } from '@angarika/react';
import { App } from './App';
import { client } from './api/client';

const root = document.getElementById('root');
if (root === null) throw new Error('#root не найден в web/index.html');

createRoot(root).render(
  <StrictMode>
    <AngarikaProvider client={client}>
      <App />
    </AngarikaProvider>
  </StrictMode>,
);
`,
    'web/src/App.tsx': `import { useQuery } from '@angarika/react';
import { client, type HealthResponse } from './api/client';

const initialHealth: HealthResponse = { ok: true, service: '${projectName}' };

export function App() {
  const health = useQuery((signal) => client.health(signal), {
    initialData: initialHealth,
  });

  return (
    <main>
      <h1>${projectName}</h1>
      <p>
        API: <code>{health.data?.service ?? '…'}</code>
        {health.error === undefined ? null : <span> — {String(health.error)}</span>}
      </p>
      <button type="button" onClick={health.refetch}>
        Проверить снова
      </button>
    </main>
  );
}
`,
  };
}

function webReadme(options: WebTemplateOptions): string {
  return `# ${webPackageName(options.projectName)}

Фронтенд для backend-проекта ${options.projectName}: Vite + React + @angarika/react.

## Запуск

\`\`\`bash
установите зависимости (npm install / pnpm install / yarn)
запустите dev-скрипт: Vite на http://127.0.0.1:5173
\`\`\`

Backend запускается отдельно (порт ${String(DEFAULT_BACKEND_PORT)}); Vite проксирует
\`/api/*\` на него, поэтому CORS не нужен. Клиент — \`src/api/client.ts\`;
типизированный контракт генерируется из IR (\`@angarika/client\`).

Backend-зависимости не меняются: UI-рантайм живёт только в этом пакете.
`;
}

/** Полный набор файлов web-пакета: путь → содержимое. */
export function webPackageFiles(options: WebTemplateOptions): Record<string, string> {
  return {
    'web/package.json': packageManifest(options),
    'web/index.html': indexHtml(options),
    'web/vite.config.ts': viteConfig(),
    'web/tsconfig.json': json({
      compilerOptions: {
        target: 'ES2022',
        lib: ['ES2022', 'DOM', 'DOM.Iterable'],
        module: 'ESNext',
        moduleResolution: 'Bundler',
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        isolatedModules: true,
        verbatimModuleSyntax: true,
        jsx: 'react-jsx',
        types: ['vite/client'],
      },
      include: ['src', 'vite.config.ts'],
    }),
    'web/src/api/client.ts': clientPlaceholder(),
    'web/README.md': webReadme(options),
    ...reactSources(options.projectName),
  };
}

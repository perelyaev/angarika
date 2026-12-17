/**
 * Статическая карта документации: подписи, заголовки и якоря.
 *
 * Живёт рядом с `app/`, а не в `server.ts`: активный пункт и breadcrumb
 * считаются из `pathname`, который layout получает от renderer'а. Отдельного
 * layout-`data` в MVP нет, поэтому карта — обычный TS-модуль сборки.
 */

export { ASSET_VERSION } from './version.js';

export const SITE_TITLE = 'Angarika — TypeScript-бэкенд на явных контрактах';
export const SITE_DESCRIPTION =
  'Angarika — открытый TypeScript-бэкенд-фреймворк на явных контрактах: ' +
  'маршруты, валидация, OpenAPI и SSR-страницы без магии.';

export interface DocsItem {
  readonly href: string;
  readonly label: string;
  readonly summary: string;
}

export interface TocEntry {
  readonly href: string;
  readonly label: string;
}

export const DOCS_ITEMS: readonly DocsItem[] = [
  {
    href: '/docs',
    label: 'Обзор',
    summary: 'Карта документации: с чего начать и куда идти дальше.',
  },
  {
    href: '/docs/getting-started',
    label: 'Быстрый старт',
    summary: 'Установка, первый проект и первый маршрут.',
  },
  {
    href: '/docs/routing',
    label: 'Маршруты',
    summary: 'Файловые конвенции `app/`, мутации и конфликты.',
  },
  {
    href: '/docs/queue',
    label: 'Очереди',
    summary: 'QueuePort, SQLite-очередь и воркер через CLI.',
  },
  {
    href: '/docs/react',
    label: 'React и страницы',
    summary: 'SSR-страницы, layouts и markdown без гидратации.',
  },
  {
    href: '/docs/cli',
    label: 'CLI',
    summary: 'Команды `angarika`: build, pages:build, generate, db.',
  },
  {
    href: '/docs/deployment',
    label: 'Деплой',
    summary: 'Systemd, nginx, healthcheck и graceful shutdown.',
  },
  {
    href: '/docs/faq',
    label: 'FAQ',
    summary: 'Короткие ответы на частые вопросы.',
  },
];

const TOC: Readonly<Record<string, readonly TocEntry[]>> = {
  '/docs/getting-started': [
    { href: '#онбординг-за-15-минут', label: 'Онбординг за 15 минут' },
    { href: '#1-создать-проект', label: '1. Создать проект' },
    { href: '#2-проверить-три-запроса', label: '2. Проверить три запроса' },
    { href: '#3-понять-srcappts', label: '3. Понять src/app.ts' },
    { href: '#4-добавить-свой-маршрут', label: '4. Добавить маршрут' },
    { href: '#5-самопроверка', label: '5. Самопроверка' },
    { href: '#если-что-то-не-так', label: 'Если что-то не так' },
    { href: '#дальше', label: 'Дальше' },
  ],
  '/docs/routing': [
    { href: '#файлы-и-маршруты', label: 'Файлы и маршруты' },
    { href: '#мутации', label: 'Мутации' },
    { href: '#переопределение-пути', label: 'Переопределение пути' },
    { href: '#конфликты', label: 'Конфликты' },
  ],
  '/docs/queue': [
    { href: '#порты-и-адаптеры', label: 'Порты и адаптеры' },
    { href: '#надёжность', label: 'Надёжность' },
    { href: '#воркер', label: 'Воркер' },
  ],
  '/docs/react': [
    { href: '#серверные-страницы', label: 'Серверные страницы' },
    { href: '#layouts', label: 'Layouts' },
    { href: '#markdown-страницы', label: 'Markdown-страницы' },
    { href: '#клиентские-хуки', label: 'Клиентские хуки' },
  ],
  '/docs/cli': [
    { href: '#частые-команды', label: 'Частые команды' },
    { href: '#маршруты-и-ir', label: 'Маршруты и IR' },
    { href: '#проверка-проекта', label: 'Проверка проекта' },
  ],
  '/docs/deployment': [
    { href: '#переменные-окружения', label: 'Переменные окружения' },
    { href: '#systemd', label: 'systemd' },
    { href: '#nginx', label: 'nginx' },
    { href: '#smoke-проверка', label: 'Smoke-проверка' },
  ],
  '/docs/faq': [
    { href: '#нужен-ли-node-24', label: 'Нужен ли Node 24?' },
    { href: '#где-живут-зависимости-ui', label: 'Где живут зависимости UI?' },
    { href: '#как-сделать-кастомную-404', label: 'Как сделать кастомную 404?' },
    { href: '#почему-нет-hydration', label: 'Почему нет hydration?' },
    { href: '#почему-задача-выполнилась-дважды', label: 'Почему задача дважды?' },
    { href: '#как-обновить-поиск-по-докам', label: 'Как обновить поиск?' },
    { href: '#почему-routelist-не-видит-файл', label: 'Почему route:list не видит файл?' },
    { href: '#есть-ли-orm', label: 'Есть ли ORM?' },
    { href: '#можно-ли-это-в-прод', label: 'Можно ли это в прод?' },
  ],
};

/** Активный пункт: точный путь или его вложенный сегмент. */
export function isActive(href: string, pathname: string): boolean {
  // /docs — индекс, а не префикс всех docs-страниц.
  if (href === '/docs') return pathname === '/docs';
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function titleFor(pathname: string): string {
  if (pathname === '/' || pathname === '') return SITE_TITLE;
  if (pathname === '/docs' || pathname === '/docs/') return `Документация — Angarika`;
  if (pathname === '/docs/search') return `Поиск — документация Angarika`;
  if (pathname === '/offline') return `Нет сети — Angarika`;

  const item = DOCS_ITEMS.find((candidate) => isActive(candidate.href, pathname));

  return item === undefined
    ? `Страница не найдена — Angarika`
    : `${item.label} — документация Angarika`;
}

export function docsItemFor(pathname: string): DocsItem | undefined {
  return DOCS_ITEMS.find((candidate) => isActive(candidate.href, pathname));
}

export function tocFor(pathname: string): readonly TocEntry[] {
  const item = docsItemFor(pathname);
  if (item === undefined) return [];

  return TOC[item.href] ?? [];
}

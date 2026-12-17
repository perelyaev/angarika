import type { ReactElement } from 'react';
import type { PageLayoutProps } from '@angarika/render-react';
import { ASSET_VERSION, DOCS_ITEMS, SITE_DESCRIPTION, isActive, titleFor } from './nav.js';

/**
 * Корневой layout: документ, header, sidebar, footer.
 *
 * React не рендерит `<!doctype html>`: его добавляет handler, когда вывод
 * начинается с `<html>`. Всё, что ниже, — разметка и крошечный скрипт
 * регистрации service worker; гидратации и клиентского бандла нет.
 */
const SERVICE_WORKER_REGISTRATION =
  "if ('serviceWorker' in navigator) { window.addEventListener('load', function () { navigator.serviceWorker.register('/sw.js').catch(function () {}); }); }";

export default function RootLayout({ children, pathname }: PageLayoutProps): ReactElement {
  const title = titleFor(pathname);
  const canonical = `https://angarika.ru${pathname === '/' ? '' : pathname}`;

  return (
    <html lang="ru">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{title}</title>
        <meta name="description" content={SITE_DESCRIPTION} />
        <meta name="theme-color" content="#0f172a" />
        <link rel="canonical" href={canonical} />
        <meta property="og:type" content="website" />
        <meta property="og:site_name" content="Angarika" />
        <meta property="og:title" content={title} />
        <meta property="og:description" content={SITE_DESCRIPTION} />
        <meta property="og:url" content={canonical} />
        <link rel="stylesheet" href={`/style.css?v=${ASSET_VERSION}`} />
        <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
        <link rel="manifest" href="/manifest.webmanifest" />
        <link rel="apple-touch-icon" href="/icons/icon-192.png" />
      </head>
      <body>
        <a className="skip-link" href="#content">
          К содержимому
        </a>

        <header className="site-header">
          <a className="brand" href="/">
            <span className="brand-mark" aria-hidden="true">
              A
            </span>
            <span className="brand-name">Angarika</span>
            <span className="brand-tag">docs</span>
          </a>
          <form className="top-search" action="/docs/search" method="get">
            <input
              name="q"
              type="search"
              placeholder="Поиск по докам"
              aria-label="Поиск по документации"
            />
          </form>
          <nav className="top-nav" aria-label="Основная навигация">
            <a href="/docs/getting-started">Документация</a>
            <a href="https://github.com/perelyaev/angarika" rel="noreferrer">
              GitHub
            </a>
          </nav>
        </header>

        <div className="layout">
          <aside className="sidebar" aria-label="Разделы документации">
            <div className="sidebar-desktop">
              <SidebarNav pathname={pathname} />
            </div>
            <details className="sidebar-mobile">
              <summary>Документация</summary>
              <SidebarNav pathname={pathname} />
            </details>
          </aside>

          <main className="content" id="content">
            {children}
          </main>
        </div>

        <footer className="site-footer">
          <p>
            Angarika — открытый TypeScript-бэкенд. Сайт собран на самом фреймворке: layouts +
            markdown.
          </p>
          <nav aria-label="Ссылки в подвале">
            <a href="/docs/getting-started">Документация</a>
            <a href="https://github.com/perelyaev/angarika" rel="noreferrer">
              GitHub
            </a>
          </nav>
        </footer>
        <script dangerouslySetInnerHTML={{ __html: SERVICE_WORKER_REGISTRATION }} />
      </body>
    </html>
  );
}

function SidebarNav({ pathname }: { readonly pathname: string }): ReactElement {
  return (
    <nav className="docs-nav" aria-label="Документация">
      <p className="docs-nav-title">Документация</p>
      <ul>
        {DOCS_ITEMS.map((item) => (
          <li key={item.href}>
            <a href={item.href} aria-current={isActive(item.href, pathname) ? 'page' : undefined}>
              {item.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

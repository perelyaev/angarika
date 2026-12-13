import type { ReactElement } from 'react';
import type { PageLayoutProps } from '@angarika/render-react';
import { docsItemFor, tocFor } from '../nav.js';

/**
 * Вложенный docs-layout: breadcrumb + правый блок «на этой странице».
 * Контент (markdown или страница) приходит фрагментом и оборачивается здесь.
 */
export default function DocsLayout({ children, pathname }: PageLayoutProps): ReactElement {
  const item = docsItemFor(pathname);
  const toc = tocFor(pathname);

  return (
    <div className="docs-shell">
      <article className="docs-article">
        <nav className="breadcrumbs" aria-label="Хлебные крошки">
          <a href="/">Главная</a>
          <span aria-hidden="true">/</span>
          <a href="/docs/getting-started">Документация</a>
          {item === undefined ? null : (
            <>
              <span aria-hidden="true">/</span>
              <span aria-current="page">{item.label}</span>
            </>
          )}
        </nav>

        {children}
      </article>

      {toc.length === 0 ? null : (
        <aside className="toc" aria-label="На этой странице">
          <p className="toc-title">На этой странице</p>
          <ul>
            {toc.map((entry) => (
              <li key={entry.href}>
                <a href={entry.href}>{entry.label}</a>
              </li>
            ))}
          </ul>
        </aside>
      )}
    </div>
  );
}

import type { ReactElement } from 'react';

/**
 * Кастомная 404: `createPageHandler({ notFound })` рендерит её в корневом
 * layout с status 404, когда маршрута нет в manifest.
 */
export default function NotFoundPage(): ReactElement {
  return (
    <section className="not-found">
      <p className="eyebrow">404</p>
      <h1>Страница не найдена</h1>
      <p className="lead">
        Возможно, ссылка устарела или страницу переименовали. Навигация и поиск по разделам — слева.
      </p>
      <p className="not-found-actions">
        <a className="button" href="/">
          На главную
        </a>
        <a className="button button-ghost" href="/docs/getting-started">
          К документации
        </a>
      </p>
      <p className="muted">
        Если вы нашли битую ссылку на сайте —{' '}
        <a href="https://github.com/perelyaev/angarika/issues">сообщите в issue</a>.
      </p>
    </section>
  );
}

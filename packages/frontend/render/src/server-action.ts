/**
 * Ссылка на server action для клиентских компонентов.
 *
 * Серверная страница создаёт `serverAction('save')`; сериализатор превращает
 * ссылку в тег, клиент восстанавливает функцию, которая шлёт `POST` с полем
 * `$action` на текущий путь. Форма React 19 (`<form action={ref}>`) передаёт
 * `FormData` — она уходит на сервер как multipart.
 */
const ACTION_TAG = '__angarika';
const ACTION_KIND = 'action';

export interface ServerActionRef {
  readonly [ACTION_TAG]: typeof ACTION_KIND;
  readonly name: string;
}

export function serverAction(name: string): ServerActionRef {
  if (name.trim() === '') throw new TypeError('serverAction: имя не должно быть пустым');
  return { [ACTION_TAG]: ACTION_KIND, name };
}

export function isServerActionRef(value: unknown): value is ServerActionRef {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return candidate[ACTION_TAG] === ACTION_KIND && typeof candidate.name === 'string';
}

/** Клиентская функция: вызывает action на текущем пути и возвращает Response. */
export function createServerAction(name: string): (formData?: FormData) => Promise<Response> {
  return async (formData?: FormData) => {
    const body = formData ?? new FormData();
    body.set('$action', name);
    return fetch(`${window.location.pathname}${window.location.search}`, {
      method: 'POST',
      body,
      credentials: 'same-origin',
      headers: { accept: 'text/html' },
    });
  };
}

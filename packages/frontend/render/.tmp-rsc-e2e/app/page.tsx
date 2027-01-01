import { createElement } from 'react';
export default function Page() {
  return createElement('main', null,
    createElement('h1', null, 'home'),
    createElement('a', { href: '/other' }, 'go')
  );
}

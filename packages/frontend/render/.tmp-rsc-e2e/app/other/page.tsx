import { createElement } from 'react';
import Counter from '../counter.js';
export default function Page() {
  return createElement('main', null,
    createElement('h1', null, 'other'),
    createElement(Counter, null)
  );
}

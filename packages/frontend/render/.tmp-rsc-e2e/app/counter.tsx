'use client';
import { createElement, useState } from 'react';
export default function Counter() {
  const [n, setN] = useState(2);
  return createElement('button', { onClick: () => setN(n + 1) }, 'counter:' + String(n));
}

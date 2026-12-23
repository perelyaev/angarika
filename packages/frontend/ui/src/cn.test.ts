import { describe, expect, it } from 'vitest';
import { cn } from './cn.js';

describe('cn', () => {
  it('склеивает непустые строки и отбрасывает пустые значения', () => {
    expect(cn('a', undefined, 'b', false, '', null, 'c')).toBe('a b c');
  });

  it('возвращает пустую строку без классов', () => {
    expect(cn()).toBe('');
  });
});

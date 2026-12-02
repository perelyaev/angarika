import { describe, expect, it } from 'vitest';
import { isValidCloseCode } from './ws.js';

describe('isValidCloseCode', () => {
  it.each([
    [1000, true],
    [1001, true],
    [1011, true],
    [3000, true],
    [4999, true],
    [1002, false],
    [1006, false],
    [1015, false],
    [2999, false],
    [5000, false],
    [0, false],
  ])('код %i → %s', (code, expected) => {
    expect(isValidCloseCode(code)).toBe(expected);
  });

  it('отклоняет нецелые коды', () => {
    expect(isValidCloseCode(3000.5)).toBe(false);
    expect(isValidCloseCode(Number.NaN)).toBe(false);
  });
});

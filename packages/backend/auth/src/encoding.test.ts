import { describe, expect, it } from 'vitest';
import { decodeBase64Url, encodeBase64Url } from './encoding.js';

describe('base64url', () => {
  it('кодирует и декодирует roundtrip', () => {
    const samples = [
      new Uint8Array([]),
      new Uint8Array([0]),
      new Uint8Array([255]),
      new Uint8Array([1, 2, 3]),
      new TextEncoder().encode('привет'),
      new TextEncoder().encode('{"alg":"HS256"}'),
    ];

    for (const sample of samples) {
      const encoded = encodeBase64Url(sample);
      expect(encoded).not.toContain('=');
      expect(encoded).toMatch(/^[A-Za-z0-9_-]*$/u);
      expect(Array.from(decodeBase64Url(encoded) ?? [])).toEqual(Array.from(sample));
    }
  });

  it('пустая строка — пустые байты', () => {
    expect(encodeBase64Url(new Uint8Array([]))).toBe('');
    expect(decodeBase64Url('')).toEqual(new Uint8Array([]));
  });

  it('padding и символы вне алфавита — null', () => {
    expect(decodeBase64Url('a=')).toBeNull();
    expect(decodeBase64Url('a+b')).toBeNull();
    expect(decodeBase64Url('a/b')).toBeNull();
    expect(decodeBase64Url('a b')).toBeNull();
    expect(decodeBase64Url('абв')).toBeNull();
  });

  it('невозможная длина (4n+1) — null', () => {
    expect(decodeBase64Url('a')).toBeNull();
    expect(decodeBase64Url('abcde')).toBeNull();
  });

  it('неканонические остатки бит — null', () => {
    // "AB" и "AC" дали бы один и тот же байт: мягкое кодирование запрещено,
    // у байтов должно быть ровно одно текстовое представление.
    expect(decodeBase64Url('AA')).toEqual(new Uint8Array([0]));
    expect(decodeBase64Url('AB')).toBeNull();
    expect(decodeBase64Url('AC')).toBeNull();
    expect(decodeBase64Url('AAB')).toBeNull();
    expect(decodeBase64Url('AAA')).toEqual(new Uint8Array([0, 0]));
  });
});

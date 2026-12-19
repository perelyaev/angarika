import { describe, expect, it } from 'vitest';
import { checksumOf, normalizeSql } from './checksum.js';

describe('checksum', () => {
  it('SHA-256: 64 hex-символа и стабильность', () => {
    const checksum = checksumOf('CREATE TABLE users (id INTEGER);');

    expect(checksum).toMatch(/^[0-9a-f]{64}$/u);
    expect(checksumOf('CREATE TABLE users (id INTEGER);')).toBe(checksum);
  });

  it('переводы строк нормализуются: CRLF и LF дают один checksum', () => {
    expect(normalizeSql('a\r\nb\rc')).toBe('a\nb\nc');
    expect(checksumOf('a\r\nb')).toBe(checksumOf('a\nb'));
  });

  it('изменение содержимого меняет checksum', () => {
    expect(checksumOf('SELECT 1;')).not.toBe(checksumOf('SELECT 2;'));
  });
});

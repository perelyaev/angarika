import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { VERSION } from './index.js';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

describe('VERSION', () => {
  it('совпадает с версией пакета — релиз синхронизирует оба', () => {
    expect(VERSION).toBe(manifest.version);
  });
});

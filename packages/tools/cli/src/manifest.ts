import { readFileSync } from 'node:fs';

export interface CliManifest {
  readonly name: string;
  readonly version: string;
}

const FALLBACK: CliManifest = { name: '@angarika/cli', version: '0.0.0' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Свой package.json: имя и версию показывает help/about.
 * Файл лежит в корне пакета рядом с dist, поэтому URL считается от модуля.
 */
export function readCliManifest(): CliManifest {
  try {
    const raw: unknown = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    );
    if (!isRecord(raw)) return FALLBACK;

    const name = typeof raw.name === 'string' ? raw.name : FALLBACK.name;
    const version = typeof raw.version === 'string' ? raw.version : FALLBACK.version;
    return { name, version };
  } catch {
    return FALLBACK;
  }
}

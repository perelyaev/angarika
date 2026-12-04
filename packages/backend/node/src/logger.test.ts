import { afterEach, describe, expect, it } from 'vitest';
import { stderrLogger } from './logger.js';

const chunks: string[] = [];
const originalWrite = process.stderr.write.bind(process.stderr);

function capture(): void {
  chunks.length = 0;
  process.stderr.write = (chunk: string | Uint8Array) => {
    chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
    return true;
  };
}

afterEach(() => {
  process.stderr.write = originalWrite;
});

describe('stderrLogger', () => {
  it('пишет одну JSON-строку с полями', () => {
    capture();
    const logger = stderrLogger({ level: 'info' });

    logger.info('request', { method: 'GET', status: 200 });

    expect(chunks).toHaveLength(1);
    const entry = JSON.parse(chunks[0] ?? '{}') as Record<string, unknown>;

    expect(entry).toMatchObject({ level: 'info', msg: 'request', method: 'GET', status: 200 });
    expect(typeof entry.ts).toBe('string');
  });

  it('фильтрует уровни ниже порога', () => {
    capture();
    const logger = stderrLogger({ level: 'warn' });

    logger.debug('d');
    logger.info('i');
    logger.warn('w');

    expect(chunks).toHaveLength(1);
    expect(JSON.parse(chunks[0] ?? '{}')).toMatchObject({ level: 'warn' });
  });

  it('читает ANGARIKA_LOG_LEVEL из окружения', () => {
    capture();
    const logger = stderrLogger({ env: { ANGARIKA_LOG_LEVEL: 'error' } });

    logger.warn('w');
    logger.error('e');

    expect(chunks).toHaveLength(1);
    expect(JSON.parse(chunks[0] ?? '{}')).toMatchObject({ level: 'error' });
  });
});

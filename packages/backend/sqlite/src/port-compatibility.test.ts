import { describe, expectTypeOf, it } from 'vitest';
import type { QueuePort, StoragePort } from '@angarika/db';
import type { QueuePortLike, StorageContractOptions } from '@angarika/testing';

describe('структурные копии портов в @angarika/testing', () => {
  it('принимают реальные типы из @angarika/db', () => {
    expectTypeOf<QueuePort>().toExtend<QueuePortLike>();
    expectTypeOf<StoragePort>().toExtend<Awaited<ReturnType<StorageContractOptions['create']>>>();
  });
});

import { DatabaseSync } from 'node:sqlite';
import { describeAuditContract } from '@angarika/testing';
import { describe, expect, it } from 'vitest';
import { SqliteAuditStore } from './audit.js';

const db = new DatabaseSync(':memory:');
const defaultTable = 'angarika_audit_store';

describeAuditContract('SqliteAuditStore', {
  create: () => new SqliteAuditStore({ db }),
  cleanup: () => {
    db.exec(`DELETE FROM ${defaultTable}`);
  },
});

describe('SqliteAuditStore: таблица', () => {
  it('создаётся идемпотентно', () => {
    const first = new SqliteAuditStore({ db, table: 'audit_idempotent' });
    const second = new SqliteAuditStore({ db, table: 'audit_idempotent' });
    return first
      .append({
        at: 1,
        actorId: 'owner',
        commandId: 'a',
        requestId: 'r',
        result: 'ok',
      })
      .then(async () => {
        const page = await second.list();
        expect(page.items).toHaveLength(1);
      });
  });
});

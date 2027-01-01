import { PGlite } from '@electric-sql/pglite';
import { describeAuditContract } from '@angarika/testing';
import { afterAll } from 'vitest';
import { createPostgresAuditStore } from './audit.js';

const db = new PGlite();
describeAuditContract('PostgresAuditStore', {
  create: () => createPostgresAuditStore(db, { table: 'audit_contract' }),
  cleanup: async () => {
    await db.query('DELETE FROM audit_contract');
  },
});

afterAll(async () => {
  await db.query('DROP TABLE IF EXISTS audit_contract');
  await db.close();
});

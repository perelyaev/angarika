import type { Migration } from '@angarika/migrations';

/**
 * Идентификатор внутренней миграции схемы очереди.
 *
 * Менять `up` нельзя: раннер сверяет checksum и откажется работать с уже
 * применённой миграцией. Изменения схемы — только новой миграцией.
 */
export const QUEUE_SCHEMA_MIGRATION_ID = '001_queue_schema';

/**
 * Схема из `docs/design/queue-sqlite.md`.
 *
 * `queue_dead_letters_failed_at` — единственный индекс сверх дизайна: без него
 * TTL-очистка DLQ (`failedTtlMs`) сканирует всю таблицу на каждом запуске.
 */
export const queueSchemaMigration: Migration = {
  id: QUEUE_SCHEMA_MIGRATION_ID,
  up: `
    CREATE TABLE queue_jobs (
      id             TEXT PRIMARY KEY,
      queue          TEXT NOT NULL,
      name           TEXT NOT NULL,
      payload        TEXT NOT NULL,
      status         TEXT NOT NULL CHECK (status IN ('queued', 'reserved')),
      attempts       INTEGER NOT NULL DEFAULT 0,
      max_attempts   INTEGER NOT NULL,
      available_at   INTEGER NOT NULL,
      reserved_until INTEGER,
      reserved_by    TEXT,
      last_error     TEXT,
      created_at     INTEGER NOT NULL,
      updated_at     INTEGER NOT NULL
    );

    CREATE INDEX queue_jobs_claim
      ON queue_jobs(queue, status, available_at);

    CREATE INDEX queue_jobs_visibility
      ON queue_jobs(status, reserved_until);

    CREATE TABLE queue_dead_letters (
      id         TEXT PRIMARY KEY,
      queue      TEXT NOT NULL,
      name       TEXT NOT NULL,
      payload    TEXT NOT NULL,
      attempts   INTEGER NOT NULL,
      error      TEXT,
      failed_at  INTEGER NOT NULL
    );

    CREATE INDEX queue_dead_letters_failed_at
      ON queue_dead_letters(failed_at);
  `,
  down: `
    DROP TABLE queue_dead_letters;
    DROP TABLE queue_jobs;
  `,
};

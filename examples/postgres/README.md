# PostgreSQL example

Angarika with a real PostgreSQL: `StoragePort` with TTL, an outbox, and a
transaction boundary that keeps "command + message" atomic.

## Requirements

- Node.js 24 or newer
- PostgreSQL 14+ (or PGlite if you swap the pool — see below)

## Run

```bash
cd examples/postgres
pnpm install
DATABASE_URL=postgres://user:pass@127.0.0.1:5432/app pnpm dev
```

The server listens on `http://127.0.0.1:3000` (override with `PORT`).
Tables are created on startup: `angarika_kv`, `angarika_outbox`,
`angarika_idempotency`.

```bash
# KV with a 60 second TTL
curl -X PUT http://localhost:3000/kv/greeting \
  -H 'content-type: application/json' -d '{"value":"hello"}'
curl http://localhost:3000/kv/greeting

# Command + outbox message in one transaction
curl -X POST http://localhost:3000/notes \
  -H 'content-type: application/json' -d '{"text":"first note"}'

# Worker drains the outbox
curl -X POST http://localhost:3000/outbox/drain
```

## Idempotent command

`POST /notes/:key` shows the idempotency contract:

```bash
curl -X POST http://localhost:3000/notes/order-42 \
  -H 'content-type: application/json' -d '{"text":"same"}'
# {"kind":"started","response":{"id":"..."}}

curl -X POST http://localhost:3000/notes/order-42 \
  -H 'content-type: application/json' -d '{"text":"same"}'
# {"kind":"replay","response":{"id":"..."}}   — same id, no second message

curl -X POST http://localhost:3000/notes/order-42 \
  -H 'content-type: application/json' -d '{"text":"different"}'
# {"kind":"conflict"}                        — same key, different payload
```

## Why the transaction takes a dedicated connection

`createPostgresUnitOfWork` asks the pool for a dedicated client and releases it
at the end. Without that, `BEGIN` and `COMMIT` can land on different pool
connections, and a rollback would not remove the outbox message. PGlite has a
single session and needs no `connect()`.

`pool.query(...)` inside `run` would take a _different_ connection and stay
outside the transaction. For your own writes inside a transaction use the
Prisma path (`tx` in the context) — see the `prisma-admin` example.

## Files

- `src/server.ts` — the whole application;
- `package.json` — standalone dependencies;
- `tsconfig.json` — type-checking configuration.

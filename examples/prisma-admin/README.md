# Prisma + admin example

Angarika with Prisma on PostgreSQL: the admin stores sessions, audit, users and
MFA in PostgreSQL through ports, and a domain command commits together with its
outbox message in one Prisma transaction.

## Requirements

- Node.js 24 or newer
- PostgreSQL 14+

## Run

```bash
cd examples/prisma-admin
pnpm install
DATABASE_URL=postgres://user:pass@127.0.0.1:5432/app pnpm prisma:generate
DATABASE_URL=... ADMIN_PASSWORD='correct horse battery staple' pnpm dev
```

Apply the domain schema once (the example ships a single `Note` model):

```bash
DATABASE_URL=... pnpm exec prisma db push
```

The server listens on `http://127.0.0.1:3000` (override with `PORT`); the
console is at `/admin/`.

## What it shows

**1. Admin without SQLite.** `createPostgresAdminStorage` gives the admin
`AdminStoragePort` backed by PostgreSQL. `createPostgresUnitOfWork` supplies the
transaction boundary. Nothing in `@angarika/admin` knows about PostgreSQL.

**2. Command + outbox in one transaction.** `PrismaUnitOfWork.run` hands you
`{ tx, outbox, idempotency }`. `tx` is the Prisma transaction client, so your
own models are written in the same transaction as the outbox message:

```ts
await unitOfWork.run(async ({ tx, outbox }) => {
  await tx.$executeRawUnsafe('INSERT INTO "Note" (id, text) VALUES ($1, $2)', id, text);
  return outbox.enqueue({ topic: 'note.created', payload: { id, text } });
});
```

If `run` throws, both the note and the message roll back.

**3. Worker outside the transaction.** `createPostgresOutbox(pool)` claims and
completes messages in short separate transactions:

```bash
curl -X POST http://localhost:3000/outbox/drain
```

## Try it

```bash
curl -X POST http://localhost:3000/notes \
  -H 'content-type: application/json' -d '{"text":"first note"}'
# {"id":"...","outboxId":"..."}

curl http://localhost:3000/notes
curl -X POST http://localhost:3000/outbox/drain

# Admin API: anonymous request is rejected
curl -i http://localhost:3000/admin/api/manifest          # 401

# Log in (cookie is stored by the console at /admin/)
curl -i -X POST http://localhost:3000/admin/api/session \
  -H 'content-type: application/json' \
  -H 'origin: http://127.0.0.1:3000' \
  -d '{"password":"correct horse battery staple"}'
```

## Prisma 7 and 8

The adapters accept a structural `PrismaClientLike` (`$transaction`), not a
specific client version, so the same code works with Prisma 7 and 8. They use
raw SQL and do not need your models or `prisma generate` — only the client.

## Files

- `src/server.ts` — the whole application;
- `prisma/schema.prisma` — the domain model;
- `prisma.config.ts` — Prisma CLI config (Prisma 7+);
- `package.json` — standalone dependencies.

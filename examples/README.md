# Examples

Small, runnable examples that show the shortest path to a working Angarika app.
Each example is standalone and has its own `README.md`, `package.json` and
instructions.

- [`hello-api/`](./hello-api/README.md) — minimal Node server with two routes.
- [`postgres/`](./postgres/README.md) — PostgreSQL: `StoragePort` with TTL,
  outbox and a transaction boundary for "command + message".
- [`prisma-admin/`](./prisma-admin/README.md) — Prisma + admin on PostgreSQL:
  sessions, audit and users in the database, `tx` in the unit-of-work context.
- [`agent/`](./agent/README.md) — one app, two interfaces: HTTP and MCP tools
  generated from the same routes.

The examples use the published `@angarika/*` packages and do not require the
monorepo build. `hello-api` and `postgres` run with nothing but Node;
`prisma-admin` needs PostgreSQL and `pnpm prisma:generate`.

All examples are typechecked in CI, so they cannot rot silently.

# Hello API

Minimal HTTP API on Angarika with two routes and graceful shutdown.

## Requirements

- Node.js 24 or newer
- pnpm (or npm / yarn)

## Run

```bash
cd examples/hello-api
pnpm install
pnpm dev
```

The server listens on `http://localhost:3000` (override with `PORT`).

```bash
curl http://localhost:3000/health
# {"ok":true}

curl http://localhost:3000/hello/Angarika
# {"hello":"Angarika"}
```

`Ctrl+C` sends `SIGINT` and triggers `server.shutdown()`.

## Files

- `src/server.ts` — the whole application;
- `package.json` — standalone dependencies;
- `tsconfig.json` — type-checking configuration.

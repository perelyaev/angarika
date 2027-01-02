# Agent example

One application, two interfaces: HTTP for people and MCP for agents. Routes are
described once; `@angarika/mcp` turns them into tools, so nothing is duplicated
by hand.

## Requirements

- Node.js 24 or newer

## Run

```bash
cd examples/agent
pnpm install

# HTTP
pnpm dev
curl http://127.0.0.1:3000/notes

# MCP over stdio
pnpm mcp
```

`pnpm mcp` reads JSON-RPC from stdin and writes to stdout, which is exactly what
an MCP client expects. Tools are listed on stderr so stdout stays clean:

```text
MCP: 5 инструментов
  - get_health
  - get_notes
  - post_notes
  - get_notes_id
  - delete_notes_id
```

## Connect an agent

Add the server to your MCP client config (Claude Desktop, Cursor, any client
that speaks MCP over stdio):

```json
{
  "mcpServers": {
    "angarika-notes": {
      "command": "npx",
      "args": ["tsx", "/absolute/path/to/examples/agent/src/mcp.ts"]
    }
  }
}
```

## Try it by hand

```bash
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"post_notes","arguments":{"text":"from an agent"}}}' \
  '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"get_notes","arguments":{}}}' \
  | pnpm mcp
```

## What the tool list shows

- **Names come from the IR** (`operationIdOf`): `get_notes`, `post_notes`,
  `get_notes_id`.
- **`inputSchema` is real JSON Schema** built from the route schemas — the
  `text` field carries `minLength`/`maxLength` from the zod schema.
- **`readOnlyHint`** marks reads; mutations are visible before the call.
- **`mutations: false` by default.** This example enables it explicitly.

`tools/call` goes through `app.handle()`: middleware, guards, validation and
error format are the same as for an HTTP client. There is no separate "MCP
security".

## Why `toJsonSchema` is passed explicitly

The core does not know about validators. For zod it is `z.toJSONSchema`; the
same converter is used by the OpenAPI generator and the typed client
generator. Swap it for valibot/arktype if you use another Standard Schema
validator.

## Files

- `src/app.ts` — routes, shared by HTTP and MCP;
- `src/server.ts` — HTTP server;
- `src/mcp.ts` — MCP server over stdio;
- `package.json` — standalone dependencies.

# Angarika 3.19.0 — external architecture review

Audience: an independent engineer reviewing the framework before it is used by
an external product team. The document is intentionally blunt about maturity:
Angarika is a complete 1.x framework, not a drop-in replacement for
Express/Fastify/Nest/Next.

|               |                                                    |
| ------------- | -------------------------------------------------- |
| Review target | tag `v3.19.0`, commit `757dfd1`                    |
| Packages      | 27 (26 under `@angarika/*` + `create-angarika`)    |
| Tests         | ≈1,325 across package suites; `pnpm verify` 291/5  |
| CI            | ubuntu-latest + windows-latest, Node 24 and 26     |
| Registry      | 27/27 `latest = 3.19.0`, 27/27 npm provenance      |
| Review budget | 2–3 hours for the checklist, 1 day for a deep dive |

## 1. What Angarika is

Angarika is a TypeScript backend-first framework with a portable core and
explicit ports. One application IR drives runtime routing, validation,
OpenAPI, a typed client, MCP tools and the CLI. Adapters for storage, queue,
rate limiting, mail, SQLite/Postgres/Redis, auth, admin and PWA live in
separate packages. A recent 2.0 line adds a Next-like `src/app` scanner,
server-side rendering ports, static generation, islands and a framework-free
HTML renderer.

The design goal is **contracts over magic**: dependency direction is enforced
by `check:layers`, public API by golden snapshots, and adapters by shared
contract suites and tarball smoke tests.

## 2. Scope of this review

In scope:

- package boundaries, dependency direction and public API stability;
- HTTP core and Node transport: middleware, errors, streaming, shutdown,
  trusted proxies, security headers;
- port semantics: storage, queue (at-least-once, DLQ/requeue), rate limit;
- file routing / SSG / islands / HTML: correctness and security;
- release engineering: 27-package release, provenance, failure modes;
- documentation accuracy against the shipped code.

Out of scope:

- UI/design of the admin console and docs-site;
- benchmarks against other frameworks (none are claimed);
- product features (domains, subscriptions, posting) — explicitly frozen.

## 3. Architecture in one page

```text
@angarika/core          App, Router, Context, validation, CORS, rate-limit,
                       metrics, TracerPort, no node:* imports
        │
@angarika/node         node:http transport, static files, shutdown, logging
@angarika/websocket    WS transport (ws)
        │
ports + adapters       db (StoragePort/QueuePort), sqlite, postgres, redis,
                       auth, mail, settings, hub, testing
        │
features / admin       admin, console, queue-worker, feature health
        │
frontend               client, react, render, pwa, ui, blocks,
                       approuter / islands / html (2.0 file routing)
        │
tools                  cli, create-angarika
```

Key invariants:

- `@angarika/core` has no Node built-ins and no dependency on other
  `@angarika` packages.
- Public packages expose only declared subpaths; `check:public-api` compares
  runtime and type-only exports with a golden snapshot.
- Adapters depend on contracts, not on each other; `check:layers` parses
  `dist` imports and rejects forbidden directions.
- `RouteInfo` is the single route model; file conventions are build-time
  projections (see [route-model.md](../../docs/design/route-model.md)).
- Feature lifecycle is `start → health → stop`; queue-worker exposes health
  and dead-letter degradation through `app.health()`.

## 4. Evidence the reviewer can reproduce

```bash
pnpm install
pnpm verify
node scripts/smoke-tarballs.mjs
node scripts/release-review.mjs --version 3.19.0 --allow-tag --allow-published
```

Expected: `pnpm verify` is green, tarball smoke covers 16 scenarios, release
review reports `ok (3.19.0)`.

### Full source bundle

If the reviewer prefers one file instead of browsing the repository:

```bash
pnpm full-source
```

This writes `docs/full-source.md` (excluded from git): every tracked source,
test, manifest, workflow and build script, grouped by path with fenced code.
It also writes `docs/full-source-parts/part-*.md` (~0.7–0.8 MB each) for
channels that truncate large uploads.
It is generated from the `v3.19.0` code and records both the release commit and
the working-tree commit. The bundle intentionally excludes `docs/`, lockfiles,
`dist`, `node_modules` and generated copies; this dossier remains the map for
documentation.

`pnpm verify` includes:

| Gate                     | What it proves                                    |
| ------------------------ | ------------------------------------------------- |
| build + typecheck        | all 27 packages compile with strict TS            |
| check:packages           | exports/main/types/files are consistent           |
| check:naming             | ADR 0009 package/subpath/public-name rules        |
| check:layers             | dependency direction in built `dist`              |
| check:public-api         | golden public API per package                     |
| check:api-reference      | generated reference is current                    |
| check:generators         | OpenAPI/client/MCP generated from the same IR     |
| check:links / check:llms | docs links and `llms.txt` are current             |
| check:private-leaks      | unpublished/private files are not in packages     |
| check:tarballs           | package can be installed and imported alone       |
| check:node-sqlite        | `node:sqlite` works without `ExperimentalWarning` |
| lint + format            | ESLint/Prettier across the tree                   |
| package tests            | 296 tests, 5 skipped (env-dependent)              |

## 5. Honest maturity compared with the market

These percentages are **subjective feature-breadth estimates**, not
benchmarks. They compare a production scenario, not lines of code.

| Framework          | Estimate | Angarika already has                                                                      | Angarika lacks                                                                                     |
| ------------------ | -------: | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Express            |     ~70% | core HTTP, router, middleware, context, CORS, rate limit, static files, graceful shutdown | mature middleware ecosystem, multipart, HTTP/2, templates, community                               |
| Fastify            |  ~60–65% | schema validation, router, hooks-like middleware, logging, metrics                        | plugin ecosystem, compiled serializers, lifecycle hooks, HTTP/2, multipart                         |
| Nest               |  ~50–55% | feature/module composition, ports, guards, CLI, testing                                   | decorators/DI container, GraphQL, microservices, interceptors, enterprise ecosystem                |
| Next               |  ~40–45% | file routing, SSG, layouts, markdown, islands, static HTML                                | RSC, dynamic SSR, ISR/revalidate, image optimization, edge runtime, HMR dev server, full hydration |
| Full-stack overall |  ~55–60% | backend + IR + OpenAPI/client/MCP + admin + storage/queue                                 | ecosystem, React runtime depth, DevOps integrations, benchmark history                             |

What is genuinely stronger than the listed frameworks:

- one IR produces runtime routing, validation, OpenAPI, typed client and MCP
  tools — no duplicate contracts;
- port/adapters with contract suites (storage, queue, rate limit, mail,
  migrations, HTTP/WS transports) and tarball smoke isolation;
- admin API/console, auth, PWA, SQLite/Postgres/Redis adapters out of the box;
- deterministic release gates: 27-package publish order, provenance, golden
  API, layer rules.

What is weaker:

- no external ecosystem, few third-party adapters, no community;
- no published benchmarks or long-running production case studies;
- 2.0 file-routing stack is library-complete but not integrated end-to-end
  (see §7);
- a single release group for all packages until an external consumer exists.

## 6. Security posture

Reviewed and tested:

- security headers in the Node transport, trusted proxies with separate
  IPv4/IPv6 CIDR lists, mapped-IPv6 normalization;
- auth: JWT HS256 helpers, admin owner sessions, CSRF, HttpOnly/Secure
  cookies, login rate limiting (nginx + application);
- request validation via Standard Schema, response validation in dev;
- SSG path traversal is rejected and covered by a test;
- islands: attribute escaping, `Object.hasOwn` registry lookup, raw HTML only
  through explicit `trustedChildren`;
- `@angarika/html`: escaping by default, `raw()` explicit, arrays/cycles
  checked, documentation warns about quoted attributes and URL schemes;
- secrets are never logged by the request logger; privacy test checks
  `Authorization`/body fields.

Residual risks and explicit limitations:

- `trustedChildren` and `raw()` are trust boundaries; a reviewer should check
  that documentation is sufficient;
- HTML escaping does not validate URL schemes (`javascript:`) or `on*`
  attributes; caller must validate context;
- admin protection is split between the app and the deployment nginx config;
- no external security audit, no fuzzing, no dependency-supply-chain audit
  beyond tarball/private-leak gates.

## 7. File routing / 2.0 status

R1–R5 are implemented and published:

| Step | Deliverable                                   | Status |
| ---- | --------------------------------------------- | ------ |
| R1   | `@angarika/approuter` scans `src/app` into IR | done   |
| R2   | `PageRenderer` port + React renderer          | done   |
| R3   | `renderStaticPages` / `writeStaticPages`      | done   |
| R4   | `@angarika/islands` markup + client loader    | done   |
| R5   | `@angarika/html` template without React       | done   |

Known integration gaps (review them as product risks, not hidden defects):

1. `src/app` is scanned and visible in `route:list`, but not yet registered in
   the runtime; `pages:build` still operates on `app/`.
2. `renderStaticPages` has no `generateStaticParams`; dynamic routes are
   skipped.
3. `@angarika/islands` ships the loader, but no `*.island.tsx` registry
   bundling/build step.
4. `@angarika/html` is standalone; it is not yet an alternative
   `PageRenderer` for the React handler.
5. Render split (runtime-handler vs build-tooling) is intentionally deferred
   until a second build-tooling consumer is agreed.

Estimated completion: 1.x finish criteria 100%, 2.0 architecture ~80%,
end-to-end `src/app → build → serve` ~60–65%, overall public framework ~85%.

## 8. Risk register

| Severity | Risk                                         | Evidence / mitigation                                            |
| -------- | -------------------------------------------- | ---------------------------------------------------------------- |
| High     | `src/app` runtime integration missing        | scanner and `route:list` work; no generated app registration yet |
| High     | SSG skips dynamic routes                     | no `generateStaticParams`; documented in `page-render.md`        |
| High     | islands registry build missing               | loader + markup only; build step is an app responsibility        |
| Medium   | render split deferred                        | deferred by design; needs a trigger decision                     |
| Medium   | publish CI can fail on transient Rekor 409   | observed on `@angarika/pwa`; rerun succeeded, no retry yet       |
| Medium   | docs drift                                   | `framework-finish.md` says 18 packages, roadmap says 24; now 27  |
| Medium   | production docs-site is on 3.11.0            | packages are 3.19.0; content not deployed                        |
| Medium   | no benchmarks / no external production users | no performance claims in docs                                    |
| Low      | single release group                         | accepted until independent external cadence                      |
| Low      | no fuzzing/security audit                    | contract and XSS tests exist, audit does not                     |

## 9. Questions for the reviewer

Please answer with severity and file:line where possible.

### Core and HTTP

1. Is `App`/`RequestPipeline` small enough to reason about, or does the
   remaining coupling hide a future God-class?
2. Are error mapping, request IDs, streaming/SSE and shutdown semantics safe
   under slow clients and aborted requests?
3. Is the `trustedProxies` implementation correct for dual-stack deployments
   and hostile `X-Forwarded-For` chains?

### Ports and concurrency

4. Do `StoragePort`, `QueuePort` and `RateLimitPort` have enough guarantees
   for multi-instance Postgres/Redis deployments? Where are the races?
5. Is at-least-once queue behavior (claim/ack/nack/visibility/DLQ/requeue)
   documented and testable enough for an operator?
6. Are contract suites strong enough to prevent adapter drift?

### File routing and rendering

7. Is the `src/app` scanner convention sound (dynamic segments, groups,
   catch-all, layout chain, page/route conflicts)?
8. Is the SSG design safe: paths, `data()` timeout, synthetic Request,
   markdown/trusted HTML?
9. Do islands and `@angarika/html` have a clear enough trust boundary, or do
   they invite XSS misuse?

### API and packages

10. Are 27 packages justified, or should some be merged/split?
11. Is the one-word naming rule + golden API + semver process sufficient for
    1.x stability?
12. Does the IR really remove duplication, or is it a second source of truth?

### Release and operations

13. Is publishing 27 packages from one tag with provenance acceptable, or
    should independent release groups/changesets be adopted now?
14. What should the retry policy be for npm/Rekor transient 409s?
15. Which documentation must be fixed before an external team adopts the
    framework?

## 10. Suggested review plan

1. **30 min** — read this dossier, `README.md`, `docs/design/composable-architecture.md`.
2. **45 min** — run `pnpm verify`; inspect the tiered gates and the 296 tests.
3. **45 min** — deep dive one area: HTTP/security or queue/adapters.
4. **30 min** — deep dive file routing / SSG / islands (R1–R5).
5. **30 min** — write findings as `[P0/P1/P2] file:line — problem; fix`.

## 11. Appendix: package inventory

Backend (16): `core`, `node`, `websocket`, `auth`, `openapi`, `mcp`, `hub`,
`db`, `sqlite`, `postgres`, `redis`, `settings`, `admin`, `console`,
`testing`, `mail`.

Frontend (9): `blocks`, `client`, `react`, `pwa`, `render`, `ui`, `approuter`,
`islands`, `html`.

Tools (2): `cli`, `create-angarika`.

## 12. Appendix: documentation map

- [README](../../README.md) — entry point and package table.
- [api-reference.md](../../docs/api-reference.md) — public entry points.
- [adapter-matrix.md](../../docs/adapter-matrix.md) — adapter guarantees.
- [design/composable-architecture.md](../../docs/design/composable-architecture.md) —
  boundaries and replacement proof.
- [design/framework-finish.md](../../docs/design/framework-finish.md) — 1.x finish
  criteria.
- [design/route-model.md](../../docs/design/route-model.md) — canonical route model.
- [adr-routing.md](../../docs/adr-routing.md) — R1–R5 decisions.
- [page-render.md](../../docs/page-render.md) — handler, SSG, layouts, islands limits.
- [release-review.md](../../docs/release-review.md) — release gates.

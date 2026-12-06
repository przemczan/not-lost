# 0007: Workspace layout

The pnpm workspace has three apps (`server`, `web`, `helper`) and packages for contracts, shared core, host access, the design system and the TypeScript config.

## Context

[0003](0003-runtime-and-root-access.md) splits the web process from a root helper. The helper needs the same database schema and secret decryption as the server, and the server must be testable without hardware. The repo is already a pnpm workspace (`apps/*`, `packages/*`) with `@notlost/design-system`.

## Options weighed

- Apps `server`, `web`, `helper`; packages `contracts`, `core`, `host`.
- The same, with a `db` package and a ports-only `host-ports` package, real adapters inside the helper.
- Fewer packages: only `contracts`, shared code duplicated or placed in it.

## Decision

| Path                     | What                                                                                                                  |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `apps/server`            | The unprivileged web process: REST API, SSE, scheduler, serves the built web app.                                     |
| `apps/web`               | The React UI.                                                                                                         |
| `apps/helper`            | The root helper daemon: socket server, allow-list, argument validators.                                               |
| `packages/contracts`     | zod schemas for the REST API, SSE events and the helper protocol.                                                     |
| `packages/core`          | Database schema and migrations, secret decryption, domain logic shared by server and helper.                          |
| `packages/host`          | Host ports (USB, ZFS, SMB, rsync), the real adapters, in-memory fakes. See [0014](0014-host-adapters-and-testing.md). |
| `packages/design-system` | `@notlost/design-system`, unchanged.                                                                                  |
| `packages/tsconfig`      | Shared TypeScript config.                                                                                             |

Packages are named `@notlost/<name>`.

## Consequences

- Server and helper share one schema and one decryption implementation, so they cannot drift.
- `apps/server` reaches the host only through the helper ([0003](0003-runtime-and-root-access.md)) and uses fakes in tests. Only `apps/helper` wires the real adapters.
- The helper depends on `core` and `host`, not on `server`.
- The web app imports `contracts` and the design system only.

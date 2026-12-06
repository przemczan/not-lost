# 0013: Helper protocol

The server talks to the root helper with newline-delimited JSON over the Unix socket. Messages are zod schemas in `packages/contracts`; the helper accepts only allow-listed operations and validates their arguments itself.

## Context

[0003](0003-runtime-and-root-access.md) decided the helper, its socket and its allow-list, and left the exact protocol and argument rules open.

## Options weighed

- Newline-delimited JSON, one connection per request.
- gRPC over the socket.
- HTTP over the Unix socket.

## Decision

- One connection per request. The client sends one JSON line `{ operation, arguments }`; the helper answers with one result line, or for a long operation (`rsync`) a run handle followed by progress event lines on the same connection until a final line.
- Each operation has a zod schema for its arguments in `packages/contracts` and its own validator in the helper that checks them against what the host reports (see [0003](0003-runtime-and-root-access.md)). Unknown operations and invalid arguments are refused with an error line, and logged.
- A long-running operation is owned by the helper, not by the connection. If the connection drops (a web restart), the run goes on; a new connection can attach to it by its handle, and cancel it by handle.
- The helper uses the real adapters of `packages/host` ([0014](0014-host-adapters-and-testing.md)).

## Consequences

- No HTTP stack in the root process, a small attack surface.
- Server and helper are typed by the same schemas.
- The helper keeps the state of running operations in memory, so a helper restart ends them; the server must mark such runs as failed.
- The exact list of operations and the argument rules per operation are written in the helper's spec when it is built.

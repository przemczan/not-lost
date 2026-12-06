# 0009: API style and contracts

The server exposes a REST JSON API over HTTP. Routes, payloads and events are defined once as zod schemas in `packages/contracts`, shared by server, web and helper.

## Context

The web app is the only API client. The helper protocol ([0013](0013-helper-protocol.md)) also needs typed messages.

## Options weighed

- REST JSON with zod schemas in a contracts package.
- tRPC with zod.
- GraphQL.

## Decision

- REST JSON, resource-oriented routes under `/api`.
- Each route's params, body and response are zod schemas in `packages/contracts`. The server validates through the Fastify type provider; the web app parses responses with the same schemas.
- Live events use SSE ([0011](0011-live-run-progress.md)); their payload schemas are in `contracts` too.
- Sign-in and cookies follow [0001](0001-access-and-sign-in.md).

## Consequences

- A change to a payload is one change in `contracts`, and both sides fail typechecking until updated.
- Plain HTTP stays debuggable with curl and works behind a reverse proxy.
- No generated client; the web app uses small typed fetch helpers over TanStack Query.

# 0008: Backend and web stack

The same stack as not-unreachable: Fastify 5, zod 4 and pino on Node.js; Vite, React 19, React Router, TanStack Query and Tailwind on the design system; Vitest for tests.

## Context

The sibling Project not-unreachable already runs this stack on the same kind of target, a small self-hosted Node.js service with a React UI. The repo's supply-chain rules (exact versions, release age, no install scripts) apply to every dependency.

## Options weighed

- Reuse not-unreachable's stack.
- The same web stack with another backend framework (Hono, NestJS).
- Something else.

## Decision

- Backend: Node.js 24, TypeScript, Fastify 5 with `fastify-type-provider-zod`, zod 4, pino for logging to journald.
- Web: Vite, React 19, React Router, TanStack Query, Tailwind 4, built on `@notlost/design-system`.
- Tests: Vitest for all packages and apps; Testing Library with jsdom for the web app.
- The helper uses plain Node.js with the same zod schemas, and no HTTP framework.

## Consequences

- Known patterns and shared habits with not-unreachable.
- Every dependency still passes the workspace's supply-chain rules.
- Frameworks are fixed for v1; swapping one means a new ADR.

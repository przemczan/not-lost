# 0011: Live run progress

Run progress reaches the browser over Server-Sent Events. Events carry IDs; a reconnecting browser resumes from the last ID and reads anything missed from the database.

## Context

A run is long, one-way (server to browser) and already logged to the database ([0010](0010-persistence.md)). The helper owns `rsync` and streams progress to the server ([0013](0013-helper-protocol.md)); the server persists it and passes it on.

## Options weighed

- SSE.
- WebSocket.
- Polling with TanStack Query.

## Decision

- The server exposes SSE endpoints (a stream per run, or one global stream; the exact shape is part of the sync design). Event schemas are in `packages/contracts`.
- Each event has an ID that maps to a stored log position. On reconnect the browser sends `Last-Event-ID` and the server replays from the database, then continues live.
- The server writes each progress event to the database before sending it.

## Consequences

- Plain HTTP, works behind a reverse proxy; the proxy must not buffer `text/event-stream`.
- No second protocol or library on the server.
- Refreshing the page or a short disconnect loses nothing.
- The browser cannot send over the stream; actions such as cancel are REST calls.

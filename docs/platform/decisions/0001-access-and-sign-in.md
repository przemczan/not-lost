# 0001: Access and sign-in

NotLost is reachable on the LAN only, has one admin account with a local password, and serves plain HTTP. Remote access and TLS are the user's own VPN and reverse proxy.

## Context

The app runs root operations and can destroy snapshots, so access needs a boundary. The reference tool `nas-sync` has no login: whoever can run it as root can do everything (see [research](../research/nas-sync.md)).

## Options weighed

- Reach: LAN only, or also from the internet.
- Users: one account; several accounts with equal rights; several with roles.
- Sign-in: local password in the app; reverse-proxy or SSO header auth; no login behind a VPN.
- HTTPS: plain HTTP with optional TLS at a reverse proxy; HTTPS built into the app; required built-in TLS.

## Decision

- The app binds to a LAN address and is not exposed to the internet. Remote use goes through the user's own VPN.
- There is one user, a single admin account, and no roles.
- The user signs in with a local password stored hashed, and keeps a session cookie.
- Five wrong passwords in a row pause sign-in for 15 minutes. The pause is account-wide, stored in the database and survives a restart. During the pause the server refuses without checking the password. A correct password resets the count.
- The password is hashed with argon2id and must be at least 6 characters. The user lowered it from 12 during the NAS acceptance: the app is LAN-only, and the sign-in pause limits guessing.
- A session lives on the server: 7 days idle and 30 days absolute. The cookie `nl_session` holds a random token (the server keeps only its SHA-256) and is `HttpOnly; SameSite=Strict; Path=/` with no `Max-Age`. It is `Secure` only when the request came over HTTPS, because the app serves plain HTTP.
- Every `/api` route except `GET /api/health` and the session routes needs a session. Every write needs the header `X-NotLost-Request: 1` and a same-origin `Origin`, and its body is JSON.
- The first password is set with `reset-admin` ([platform 0005](0005-management-command.md)), so there is no first-run screen.
- The app serves plain HTTP. TLS is optional, through a reverse proxy the user runs.

## Consequences

- Anyone on the LAN can reach the login page, so the password hash, session cookie flags and login rate limiting must be done properly.
- The password crosses the LAN in clear text unless the user adds a TLS proxy; the docs must say so.
- No role or user management UI is needed in v1. Adding users or roles later is a new decision.
- Until `reset-admin` has set a password, sign-in answers that no password is set.

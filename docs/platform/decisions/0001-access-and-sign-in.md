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
- Five wrong passwords in a row pause sign-in for 15 minutes.
- The app serves plain HTTP. TLS is optional, through a reverse proxy the user runs.

## Consequences

- Anyone on the LAN can reach the login page, so the password hash, session cookie flags and login rate limiting must be done properly.
- The password crosses the LAN in clear text unless the user adds a TLS proxy; the docs must say so.
- No role or user management UI is needed in v1. Adding users or roles later is a new decision.
- The app needs a first-run way to set the admin password (open question).

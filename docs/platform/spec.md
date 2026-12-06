# Platform spec

How NotLost v1 is built and deployed. Read it for the agreed scope and terms; open points are in the [README](README.md).

## v1 scope

- A web app deployed on the NAS host, used from the browser.
- A Node.js backend and a React UI built on `@notlost/design-system` (see [design](../design/design-system.md)).
- It replaces the `nas-sync` Bash TUI. `nas-sync` is only a reference; everything is written from scratch.

## Terms

- **NAS host**: the machine that runs NotLost and the USB disks.

## Access and sign-in

- The app binds to a LAN address only. Remote access is the user's own VPN.
- One user: a single admin account, no roles.
- Sign-in uses a local password, stored hashed, with a session cookie.
- The app serves plain HTTP. TLS is optional, through a reverse proxy the user runs.

See [0001](decisions/0001-access-and-sign-in.md).

## Secrets and audit

- SMB passwords and other secrets are encrypted at rest in the database. The key is in a root-only key file on the host.
- Destructive actions (snapshot, pool and sync-delete actions) go to an append-only audit log in the database: who, what, when, result.

See [0002](decisions/0002-secrets-and-audit-log.md).

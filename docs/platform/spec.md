# Platform spec

How NotLost v1 is built and deployed. Read it for the agreed scope and terms; open points are in the [README](README.md).

## v1 scope

- A web app deployed on the NAS host, used from the browser.
- A Node.js backend and a React UI built on `@notlost/design-system` (see [design](../design/design-system.md)).
- It replaces the `nas-sync` Bash TUI. `nas-sync` is only a reference; everything is written from scratch.

## Terms

- **NAS host**: the machine that runs NotLost and the USB disks.

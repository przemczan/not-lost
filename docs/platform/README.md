# Platform

How the app runs on the NAS host, root access, users, secrets and stack. Read it for the domain's decisions and open questions.

## Links

- [Spec](spec.md)
- [Research: nas-sync](research/nas-sync.md)
- [Design system](../design/design-system.md)

## Decisions

- [0001 Access and sign-in](decisions/0001-access-and-sign-in.md): LAN only, one admin with a local password, plain HTTP with optional TLS proxy.
- [0002 Secrets and audit log](decisions/0002-secrets-and-audit-log.md): SMB credentials encrypted in the database with a root-only key file; append-only audit log of destructive actions.

## Open questions

Each question names the decision Task expected to settle it, or "no Task".

1. How is the app deployed on the host (systemd service, container, LXC) and how does it get root access? (Grilling: runtime and root access)
2. What privilege boundary separates the web server from the commands that need root? (Grilling: runtime and root access)
3. Which framework, database, job runner and API style does the stack use? (Grilling: architecture and stack)
4. How are scheduled runs triggered when the app is not running? (Grilling: architecture and stack)
5. How is the app built, installed and updated on the host? (Grilling: architecture and stack)
6. Where do config, data and logs live, and how are they backed up? (no Task)
7. How are host dependencies (`rsync`, `mount.cifs`, ZFS tools, `sanoid`) checked and installed? (no Task)
8. How does the app migrate existing nas-sync config? (no Task)
9. How is the admin password set on first run and reset if forgotten? (no Task)
10. How are the secrets key file and the database backed up without leaking secrets? (no Task)

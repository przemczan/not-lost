# Platform

How the app runs on the NAS host, root access, users, secrets and stack. Read it for the domain's decisions and open questions.

## Links

- [Spec](spec.md)
- [Research: nas-sync](research/nas-sync.md)
- [Design system](../design/design-system.md)

## Decisions

None yet.

## Open questions

Each question names the decision Task expected to settle it, or "no Task".

1. How is the app deployed on the host (systemd service, container, LXC) and how does it get root access? (Grilling: runtime and root access)
2. What privilege boundary separates the web server from the commands that need root? (Grilling: runtime and root access)
3. Who can use the app, and how do they sign in? Are there roles? (Grilling: users and secrets)
4. How are SMB passwords and other secrets stored and protected? (Grilling: users and secrets)
5. Is the app reachable only on the LAN, and is TLS needed? (Grilling: users and secrets)
6. Which framework, database, job runner and API style does the stack use? (Grilling: architecture and stack)
7. How are scheduled runs triggered when the app is not running? (Grilling: architecture and stack)
8. How is the app built, installed and updated on the host? (Grilling: architecture and stack)
9. Where do config, data and logs live, and how are they backed up? (no Task)
10. How are host dependencies (`rsync`, `mount.cifs`, ZFS tools, `sanoid`) checked and installed? (no Task)
11. How does the app migrate existing nas-sync config? (no Task)

# NotLost

NotLost keeps a NAS's data from getting lost: it copies the NAS's SMB shares to
external USB drives (ZFS pools) on a schedule, with snapshots.

## Layout

| Path                      | What it is                                                                                                                            |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `nas-sync/`               | The backup tool: a Bash TUI and cron job that mounts the shares and syncs them to the drives with rsync. See `nas-sync/README.md`.    |
| `apps/server/`            | `@notlost/server`: the Fastify web process. It serves the REST API under `/api` and the built web app.                                |
| `apps/web/`               | `@notlost/web`: the React UI, built with Vite on the design system.                                                                   |
| `apps/helper/`            | `@notlost/helper`: the root helper daemon (a stub for now).                                                                           |
| `packages/contracts/`     | `@notlost/contracts`: the zod schemas of the API, shared by server and web.                                                           |
| `packages/core/`          | `@notlost/core`: the SQLite database, its Drizzle schema and migrations.                                                              |
| `packages/host/`          | `@notlost/host`: the host ports (USB, ZFS, SMB, rsync) and their adapters, still empty.                                               |
| `packages/design-system/` | `@notlost/design-system`: tokens, components, layouts, brand and lint rules for NotLost's web UI. See `docs/design/design-system.md`. |
| `packages/tsconfig/`      | `@notlost/tsconfig`: the shared TypeScript settings.                                                                                  |
| `scripts/`                | Repository checks, such as `check-brand.ts`, and the release scripts in `scripts/release/`.                                           |
| `deploy/`                 | The installer, systemd units, host tool checks and the `notlost` command, shipped in each release.                                    |
| `docs/design/`            | Design notes.                                                                                                                         |

## Working on it

You need Node 24 (`.nvmrc`) and pnpm, through Corepack (`corepack enable`).

```sh
pnpm install
pnpm lint          # oxlint, then the brand check
pnpm typecheck
pnpm format:check
pnpm test
```

Run the app in development with two terminals. The server keeps its database in
`/var/lib/notlost/notlost.db`; point `NOTLOST_DATABASE_PATH` at a file you own:

```sh
NOTLOST_DATABASE_PATH=/tmp/notlost.db pnpm --filter @notlost/server dev
pnpm --filter @notlost/web dev    # Vite, proxying /api to the server on port 8480
```

`pnpm build` builds every package; the server's build copies the web app to
`apps/server/dist/web`, and `pnpm --filter @notlost/server start` serves it.
`pnpm --filter @notlost/core db:generate` writes a new migration after a change
to the schema.

In `packages/design-system`, `pnpm tokens:check` checks the generated CSS, and
`pnpm tokens` and `pnpm brand-icons` write it and the brand files again.

`nas-sync/` is Bash and runs on the NAS host itself; `nas-sync/install-deps.sh`
installs its `jq` and `dialog` there. Check its syntax with `bash -n`.

## Releases and install

A push to `main` releases through `.github/workflows/release.yml` when the repository variable `RELEASES_ENABLED` is `true`: per-architecture tarballs, an SBOM, `SHA256SUMS` and its ed25519 signature. The host installs with a one-line, signature-checking installer, and upgrades by running it again (`scripts/release/`, `deploy/`). See `docs/platform/install.md` for the install, upgrade, rollback and maintainer steps, and `docs/platform/deployment-spec.md` for the layout and the systemd units.

## Licence

GPL-3.0-only. See `LICENSE`.

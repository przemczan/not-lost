# NotLost

NotLost keeps a NAS's data from getting lost: it copies the NAS's SMB shares to
external USB drives (ZFS pools) on a schedule, with snapshots.

## Layout

| Path                      | What it is                                                                                                                            |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `nas-sync/`               | The backup tool: a Bash TUI and cron job that mounts the shares and syncs them to the drives with rsync. See `nas-sync/README.md`.    |
| `packages/design-system/` | `@notlost/design-system`: tokens, components, layouts, brand and lint rules for NotLost's web UI. See `docs/design/design-system.md`. |
| `packages/tsconfig/`      | `@notlost/tsconfig`: the shared TypeScript settings.                                                                                  |
| `scripts/`                | Repository checks, such as `check-brand.ts`.                                                                                          |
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

In `packages/design-system`, `pnpm tokens:check` checks the generated CSS, and
`pnpm tokens` and `pnpm brand-icons` write it and the brand files again.

`nas-sync/` is Bash and runs on the NAS host itself; `nas-sync/install-deps.sh`
installs its `jq` and `dialog` there. Check its syntax with `bash -n`.

## Licence

GPL-3.0-only. See `LICENSE`.

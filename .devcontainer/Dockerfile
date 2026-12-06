# Node 24 to match .nvmrc.
FROM node:24-bookworm

ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0

# pnpm comes from Corepack at the version package.json's packageManager pins.
RUN corepack enable && corepack prepare pnpm@12.22.0 --activate

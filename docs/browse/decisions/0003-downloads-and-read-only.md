# 0003: Downloads and read-only browsing

Browsing is read-only. The user can download single files. Folder download, file preview, restore, comparing with the live state and a file's history are not in v1.

## Context

A folder archive keeps the disk busy and files open for an unbounded time, preview needs content sniffing and sandboxing, and a restore writes into a disk's data ([research](../research/reading-files.md)). Rollback and clone are out of v1 ([snapshots 0004](../../snapshots/decisions/0004-scope-versions-and-failures.md)).

## Options weighed

- Files: download single files; folder zip too; preview too; browse only.
- Restore: none, download only; copy back in place; copy into a new folder.
- Comparing with live and file history: out of v1; in v1.

## Decision

- v1 shows name, type, size and modified time, and lets the user download one regular file at a time.
- A download is sent as `Content-Disposition: attachment` with `Content-Type: application/octet-stream`, with the name in `filename*`, and supports range requests.
- Not in v1: folder download, file preview, restoring a file or folder, comparing a snapshot with the live state, and a file's history across snapshots. The app never writes into a disk's data.
- A file is downloaded from a snapshot view the same way as from the live view.
- The answer's headers: `Content-Type: application/octet-stream`, `Content-Disposition: attachment; filename="<fallback>"; filename*=UTF-8''<name, RFC 5987>`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox; default-src 'none'`, `Cache-Control: no-store`, `Accept-Ranges: bytes`, `Last-Modified` and a weak `ETag` from the size and modification time. The ASCII fallback replaces non-ASCII characters, `"`, `\`, `/`, `;` and control characters with `_`, so CR and LF never reach a header.
- Ranges: one range (`a-b`, `a-` or a suffix `-n`) answers 206 with `Content-Range`; several ranges, another unit or a malformed header answer the whole file (200); a range starting at or past the end answers 416. An `If-Range` that doesn't match the ETag or Last-Modified answers the whole file. `HEAD` answers the headers only.
- Only a regular file with a UTF-8 name is downloaded; a symlink, special file or non-UTF-8 name answers 409 `not-downloadable`. A download aborted by the client, the session's end or the idle timeout ends the answer early, so the browser can resume it with Range.

## Consequences

- Browsing cannot corrupt a backup or collide with a sync run.
- Getting a file back is download, then copy by the user.
- The deferred features are listed in the [README](../README.md).

import type { OutgoingHttpHeaders } from "node:http";
import { pipeline } from "node:stream";
import type { BrowseTargetQuery } from "@notlost/contracts";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { BrowseService, DownloadableFile } from "./types.ts";

/** The bytes a response carries: the whole file, or one range of it. */
export interface ByteRange {
  readonly start: number;
  readonly length: number;
}

export type RangeChoice =
  { readonly kind: "whole" } | { readonly kind: "partial"; readonly range: ByteRange } | { readonly kind: "unsatisfiable" };

const SINGLE_RANGE = /^bytes=[ \t]*(\d*)-(\d*)[ \t]*$/;

/**
 * Reads a `Range` header for a file of `size` bytes (RFC 9110 §14). Only one range is served: several ranges, or a
 * header that isn't a byte range, get the whole file.
 */
export function chooseRange(header: string | undefined, size: number): RangeChoice {
  if (header === undefined) return { kind: "whole" };
  const match = SINGLE_RANGE.exec(header.trim());
  if (match === null) return { kind: "whole" };
  const [, first = "", last = ""] = match;
  if (first === "" && last === "") return { kind: "whole" };
  if (first === "") {
    const suffix = Number(last);
    if (suffix === 0 || size === 0) return { kind: "unsatisfiable" };
    const length = Math.min(suffix, size);
    return { kind: "partial", range: { start: size - length, length } };
  }
  const start = Number(first);
  const end = last === "" ? size - 1 : Math.min(Number(last), size - 1);
  if (last !== "" && Number(last) < start) return { kind: "whole" };
  if (start >= size) return { kind: "unsatisfiable" };
  return { kind: "partial", range: { start, length: end - start + 1 } };
}

/** A weak validator from the size and the modification time: the file's bytes aren't hashed (browse 0003). */
export function entityTag(file: DownloadableFile): string {
  const modified = file.modifiedAt?.getTime() ?? 0;
  return `W/"${file.sizeBytes.toString(16)}-${Math.max(0, Math.trunc(modified)).toString(16)}"`;
}

/**
 * Whether `If-Range` lets a range through: it names the current tag, or the current Last-Modified date. A weak tag
 * can't strictly validate a range (RFC 9110 §13.1.5), but it is all we have and changes with the size or the time.
 */
export function ifRangeMatches(header: string | undefined, file: DownloadableFile): boolean {
  if (header === undefined) return true;
  const value = header.trim();
  if (value.startsWith('"') || value.startsWith("W/")) return value === entityTag(file);
  const date = Date.parse(value);
  return file.modifiedAt !== null && !Number.isNaN(date) && Math.trunc(file.modifiedAt.getTime() / 1000) === Math.trunc(date / 1000);
}

/** RFC 5987 `attr-char`: everything else is percent-encoded. */
const ATTR_CHAR = /[A-Za-z0-9!#$&+\-.^_`|~]/;

function encodeRfc5987(name: string): string {
  let encoded = "";
  for (const byte of Buffer.from(name, "utf8")) {
    const character = String.fromCharCode(byte);
    encoded += byte < 0x80 && ATTR_CHAR.test(character) ? character : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return encoded;
}

/** For clients that don't read `filename*`: printable ASCII without the characters that break the header or a path. */
function asciiFallback(name: string): string {
  return name.replace(/[^\x20-\x7e]|["\\/;]/gu, "_");
}

export function contentDisposition(name: string): string {
  return `attachment; filename="${asciiFallback(name)}"; filename*=UTF-8''${encodeRfc5987(name)}`;
}

/** The headers of every download answer: never shown inline, never sniffed, never cached (browse 0003). */
function downloadHeaders(file: DownloadableFile): OutgoingHttpHeaders {
  return {
    "content-type": "application/octet-stream",
    "content-disposition": contentDisposition(file.name),
    "x-content-type-options": "nosniff",
    "content-security-policy": "sandbox; default-src 'none'",
    "cache-control": "no-store",
    "accept-ranges": "bytes",
    etag: entityTag(file),
    ...(file.modifiedAt === null ? {} : { "last-modified": file.modifiedAt.toUTCString() }),
  };
}

/** What a download answers before any byte is read: the status, the range to read and the headers. */
export interface DownloadPlan {
  readonly status: 200 | 206 | 416;
  readonly range: ByteRange;
  readonly headers: OutgoingHttpHeaders;
}

export function planDownload(file: DownloadableFile, rangeHeader: string | undefined, ifRange: string | undefined): DownloadPlan {
  const size = file.sizeBytes;
  const headers = downloadHeaders(file);
  const choice = ifRangeMatches(ifRange, file) ? chooseRange(rangeHeader, size) : ({ kind: "whole" } as const);
  if (choice.kind === "unsatisfiable") {
    return {
      status: 416,
      range: { start: 0, length: 0 },
      headers: { ...headers, "content-range": `bytes */${size}`, "content-length": 0 },
    };
  }
  if (choice.kind === "whole") return { status: 200, range: { start: 0, length: size }, headers: { ...headers, "content-length": size } };
  const { start, length } = choice.range;
  return {
    status: 206,
    range: choice.range,
    headers: { ...headers, "content-range": `bytes ${start}-${start + length - 1}/${size}`, "content-length": length },
  };
}

/** The request going away before its answer was sent: the read is aborted and the file closed on the helper. */
function abortOnDisconnect(reply: FastifyReply): AbortSignal {
  const controller = new AbortController();
  reply.raw.once("close", () => {
    if (!reply.raw.writableFinished) controller.abort(new Error("The client went away."));
  });
  return controller.signal;
}

/**
 * Answers a download: stat, then the read. Errors before the first byte throw (the route answers them as JSON); once
 * the headers are out, a failure destroys the response, so the browser sees an incomplete download it can resume.
 */
export async function sendDownload(
  browse: BrowseService,
  request: FastifyRequest,
  reply: FastifyReply,
  poolId: string,
  query: BrowseTargetQuery,
): Promise<void> {
  const file = await browse.statFile(poolId, query);
  const plan = planDownload(file, request.headers.range, headerText(request.headers["if-range"]));
  if (request.method === "HEAD" || plan.status === 416 || plan.range.length === 0) {
    reply.hijack();
    reply.raw.writeHead(plan.status, plan.headers);
    reply.raw.end();
    return;
  }
  const read = await browse.readFile(poolId, query, plan.range, abortOnDisconnect(reply));
  // The helper may have seen the file change since the stat: the bytes it sends are what the headers announce.
  const headers = { ...plan.headers, "content-length": read.range.length };
  if (plan.status === 206) {
    headers["content-range"] = `bytes ${read.range.start}-${read.range.start + read.range.length - 1}/${read.sizeBytes}`;
  }
  reply.hijack();
  reply.raw.writeHead(plan.status, headers);
  pipeline(read.stream, reply.raw, (error) => {
    if (error !== undefined && error !== null) reply.raw.destroy();
  });
}

function headerText(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

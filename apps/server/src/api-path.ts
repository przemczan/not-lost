/** The path of a request URL, without its query or fragment. */
export function pathOf(url: string): string {
  const end = url.search(/[?#]/);
  return end === -1 ? url : url.slice(0, end);
}

/** Whether a request URL (path and query) is under `/api`, where no static file or SPA fallback applies. */
export function isApiPath(url: string): boolean {
  const path = pathOf(url);
  return path === "/api" || path.startsWith("/api/");
}

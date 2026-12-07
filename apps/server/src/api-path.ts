/** Whether a request URL (path and query) is under `/api`, where no static file or SPA fallback applies. */
export function isApiPath(url: string): boolean {
  const end = url.search(/[?#]/);
  const path = end === -1 ? url : url.slice(0, end);
  return path === "/api" || path.startsWith("/api/");
}

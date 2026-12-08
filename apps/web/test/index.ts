import { render } from "@testing-library/react";
import { createElement } from "react";
import { createMemoryRouter } from "react-router";
import { vi } from "vitest";
import { App, createQueryClient } from "../src/app.tsx";
import { appRoutes } from "../src/routes.tsx";

type Answer = Response | Promise<Response> | (() => Response | Promise<Response>);

export interface FetchCall {
  readonly method: string;
  readonly url: string;
  readonly headers: Headers;
  readonly body: string | undefined;
}

/** Stubs `fetch` with answers keyed "METHOD /path" (the query string is ignored unless the key has one); any other request is a 404. */
export function mockApi(answers: Record<string, Answer>): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? "GET";
      calls.push({
        method,
        url,
        headers: new Headers(init?.headers),
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      const answer = answers[`${method} ${url}`] ?? answers[`${method} ${url.split("?")[0] ?? url}`];
      if (answer === undefined) return Promise.resolve(Response.json({ code: "not-found", message: "Not found." }, { status: 404 }));
      return Promise.resolve(typeof answer === "function" ? answer() : answer);
    }),
  );
  return calls;
}

/** The zone the session reports: the test machine's own, so times show as they did before a session set one. */
export const TEST_TIME_ZONE = new Intl.DateTimeFormat().resolvedOptions().timeZone;

export const signedIn = () => Response.json({ signedIn: true, pausedUntil: null, passwordSet: true, timeZone: TEST_TIME_ZONE });
export const signedOut = () => Response.json({ signedIn: false, pausedUntil: null, passwordSet: true, timeZone: TEST_TIME_ZONE });
export const noUnseen = () => Response.json({ unseen: 0 });

export function renderApp(path: string) {
  const router = createMemoryRouter(appRoutes, { initialEntries: [path] });
  render(createElement(App, { router, queryClient: createQueryClient() }));
  return router;
}

// Shared by the screens of every module: a hand-driven EventSource and disk fixtures.
export {
  installEventSource,
  makeDisk,
  makePartitionPool,
  makePool,
  makePoolDetail,
  makePoolStatus,
  makeScan,
  makeTwoPools,
  MockEventSource,
  summaryOf,
  warningHealth,
} from "../src/disks/test-helpers.ts";
export { makeEndedRun, makeQueue, makeRun, makeRunPage, makeScheduledRun, makeScheduleTimeline } from "../src/sync/test-helpers.ts";
export { retention } from "../src/snapshots/test-helpers.ts";

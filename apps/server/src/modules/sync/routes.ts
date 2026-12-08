import {
  cancelRunRoute,
  createJobRoute,
  deleteJobRoute,
  diskIdParamsSchema,
  diskQueueRoute,
  getJobRoute,
  getRunRoute,
  jobFieldOfPath,
  jobIdParamsSchema,
  listJobsRoute,
  listRunsRoute,
  markRunSeenRoute,
  markRunsSeenRoute,
  RUN_EVENTS_HEARTBEAT_MS,
  RUN_LOG_PAGE_MAX,
  runEventsRoute,
  runIdParamsSchema,
  runLogRoute,
  runsEventsRoute,
  startRunRoute,
  syncErrorBodySchema,
  updateJobRoute,
  type JobField,
  type RunDetail,
  type RunEvent,
  type RunsEvent,
  type RunSummary,
  type SyncErrorBody,
  type SyncErrorCode,
} from "@notlost/contracts";
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ServerResponse } from "node:http";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { answerRequestError } from "../../request-error.ts";
import { SyncError, type RunActivity, type SyncService } from "./types.ts";

export interface SyncRoutesOptions {
  /** Milliseconds between the streams' heartbeat comments. */
  readonly heartbeatMs?: number;
  /** Whether the disk exists, for the 404 of a disk's queue. */
  readonly diskExists: (diskId: string) => boolean;
}

const refusalStatus: Record<SyncErrorCode, 400 | 404 | 409 | 503> = {
  "invalid-request": 400,
  "password-required": 400,
  "not-found": 404,
  "name-in-use": 409,
  "destination-overlaps": 409,
  "job-busy": 409,
  "already-active": 409,
  finishing: 409,
  "not-cancellable": 409,
  "helper-unavailable": 503,
  "secret-key-unavailable": 503,
};

const errorSchemas = {
  400: syncErrorBodySchema,
  404: syncErrorBodySchema,
  409: syncErrorBodySchema,
  503: syncErrorBodySchema,
} as const;

const acceptedSchemas = { 202: z.undefined(), ...errorSchemas } as const;
const noContentSchemas = { 204: z.undefined(), ...errorSchemas } as const;

/**
 * A request that fails validation is a 400 in the shape of every other error here, with the first message per body
 * field so the form can show it; anything else as `answerRequestError` says.
 */
function answerValidation(error: FastifyError, _request: FastifyRequest, reply: FastifyReply): void {
  if (error.validation === undefined) {
    answerRequestError(error, reply);
    return;
  }
  const fields: Partial<Record<JobField, string>> = {};
  if (error.validationContext === "body") {
    for (const issue of error.validation) {
      const field = jobFieldOfPath(issue.instancePath.split("/").slice(1));
      if (field !== undefined && fields[field] === undefined && issue.message !== undefined) fields[field] = issue.message;
    }
  }
  const message = Object.values(fields)[0] ?? error.message;
  const body: SyncErrorBody = { code: "invalid-request", message, ...(Object.keys(fields).length === 0 ? {} : { fields }) };
  void reply.code(400).send(body);
}

const notFoundBody: SyncErrorBody = { code: "not-found", message: "Not found." };

/** Sends a refusal the service threw as its status and body; anything else is rethrown (500). */
function refuse(reply: FastifyReply, error: unknown): void {
  if (!(error instanceof SyncError)) throw error;
  const body: SyncErrorBody = {
    code: error.code,
    message: error.message,
    ...(error.fields === undefined ? {} : { fields: error.fields }),
    ...(error.runId === undefined ? {} : { runId: error.runId }),
  };
  void reply.code(refusalStatus[error.code]).send(body);
}

const isActive = (run: RunDetail): boolean => run.status === "queued" || run.status === "running";

function summaryOf(run: RunDetail): RunSummary {
  const {
    steps: _steps,
    plannedSteps: _plannedSteps,
    settings: _settings,
    exitCode: _exitCode,
    snapshotName: _snapshotName,
    snapshotDataset: _snapshotDataset,
    logSeq: _logSeq,
    logTrimmed: _logTrimmed,
    logRemovedAt: _logRemovedAt,
    seen: _seen,
    ...summary
  } = run;
  return summary;
}

/** `Last-Event-ID` when it is a seq, else `?after=`, else from the start. */
function resumePoint(lastEventId: string | string[] | undefined, after: number | undefined): number {
  if (typeof lastEventId === "string" && /^\d+$/.test(lastEventId.trim())) {
    const seq = Number(lastEventId.trim());
    if (Number.isSafeInteger(seq)) return seq;
  }
  return after ?? 0;
}

function frame(event: RunEvent | RunsEvent, id?: number): string {
  return `event: ${event.type}\n${id === undefined ? "" : `id: ${id}\n`}data: ${JSON.stringify(event)}\n\n`;
}

/** The sync routes, from their contracts. All sit under `/api`, so the session guard and the CSRF check cover them. */
export function registerSyncRoutes(app: FastifyInstance, sync: SyncService, options: SyncRoutesOptions): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  const { jobs, runs } = sync;
  const heartbeatMs = options.heartbeatMs ?? RUN_EVENTS_HEARTBEAT_MS;
  const closers = new Set<() => void>();
  // Runs before the server stops listening, so open streams do not hold the shutdown.
  app.addHook("onClose", () => {
    for (const close of closers) close();
  });

  /** Starts an event stream on the hijacked reply; `close` ends it, and the client going away cleans it up. */
  function openStream(
    request: FastifyRequest,
    reply: FastifyReply,
  ): { raw: ServerResponse; onCleanup(stop: () => void): void; close(): void } {
    reply.hijack();
    const { raw } = reply;
    raw.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    raw.write(": connected\n\n");
    const stops: (() => void)[] = [];
    const timer = setInterval(() => {
      if (!raw.writableEnded) raw.write(": heartbeat\n\n");
    }, heartbeatMs);
    const cleanup = (): void => {
      clearInterval(timer);
      for (const stop of stops.splice(0)) stop();
      closers.delete(close);
    };
    const close = (): void => {
      cleanup();
      if (!raw.writableEnded) raw.end();
    };
    closers.add(close);
    raw.on("close", cleanup);
    request.raw.on("close", cleanup);
    return {
      raw,
      onCleanup: (stop) => {
        stops.push(stop);
      },
      close,
    };
  }

  typed.route({
    method: runsEventsRoute.method,
    url: runsEventsRoute.path,
    handler: (request, reply) => {
      const stream = openStream(request, reply);
      const send = (event: RunsEvent): void => {
        if (!stream.raw.writableEnded) stream.raw.write(frame(event));
      };
      // Subscribe first, so a change while the snapshot is written is not lost.
      stream.onCleanup(
        runs.onRunChange((run) => {
          send({ type: "run.state", run });
        }),
      );
      stream.onCleanup(
        runs.onRunEnded(({ run }) => {
          send({ type: "run.ended", run: summaryOf(run) });
        }),
      );
      for (let page = 1, pageCount = 1; page <= pageCount; page += 1) {
        const active = runs.list({ filter: "active", page });
        pageCount = active.pageCount;
        for (const run of active.runs) send({ type: "run.state", run });
      }
    },
  });

  typed.route({
    method: runEventsRoute.method,
    url: runEventsRoute.path,
    schema: { params: runIdParamsSchema, querystring: runEventsRoute.query, response: errorSchemas },
    errorHandler: answerValidation,
    handler: (request, reply) => {
      const { runId } = request.params;
      if (runs.get(runId) === null) {
        void reply.code(404).send(notFoundBody);
        return;
      }
      let lastSeq = resumePoint(request.headers["last-event-id"], request.query.after);
      const stream = openStream(request, reply);
      const send = (event: RunEvent, id: number): void => {
        if (!stream.raw.writableEnded) stream.raw.write(frame(event, id));
      };
      const sendLine = (line: Extract<RunActivity, { type: "log" }>["line"]): void => {
        // A line the replay already sent comes again from the buffer; skip it, so there are no duplicates.
        if (line.seq <= lastSeq) return;
        send({ type: "run.log", line }, line.seq);
        lastSeq = line.seq;
      };
      const end = (run: RunDetail): void => {
        send({ type: "run.state", run }, run.logSeq);
        send({ type: "run.end", runId, status: run.status }, run.logSeq);
        stream.close();
      };
      const deliver = (activity: RunActivity): void => {
        switch (activity.type) {
          case "log":
            sendLine(activity.line);
            return;
          case "progress":
            send({ type: "run.progress", runId, progress: activity.progress }, activity.logSeq);
            return;
          case "state":
            send({ type: "run.state", run: activity.run }, activity.run.logSeq);
            return;
          case "end":
            end(activity.run);
        }
      };

      // Subscribe before the replay and hold what arrives meanwhile, so nothing falls between the two.
      let buffered: RunActivity[] | null = [];
      stream.onCleanup(
        runs.onRunActivity(runId, (activity) => {
          if (buffered === null) deliver(activity);
          else buffered.push(activity);
        }),
      );
      for (;;) {
        const page = runs.log(runId, { after: lastSeq, limit: RUN_LOG_PAGE_MAX, errorsOnly: false });
        for (const line of page.lines) sendLine(line);
        if (page.lines.length < RUN_LOG_PAGE_MAX) break;
      }
      const held = buffered;
      buffered = null;
      const current = runs.get(runId);
      if (current === null) {
        stream.close();
        return;
      }
      if (!isActive(current)) {
        for (const activity of held) if (activity.type === "log") sendLine(activity.line);
        end(current);
        return;
      }
      send({ type: "run.state", run: current }, current.logSeq);
      for (const activity of held) {
        if (stream.raw.writableEnded) return;
        deliver(activity);
      }
    },
  });

  typed.route({
    method: listJobsRoute.method,
    url: listJobsRoute.path,
    schema: { querystring: listJobsRoute.query, response: { 200: listJobsRoute.response, ...errorSchemas } },
    errorHandler: answerValidation,
    handler: (request) => ({
      jobs: jobs.list({
        ...(request.query.poolId === undefined ? {} : { poolId: request.query.poolId }),
        ...(request.query.diskId === undefined ? {} : { diskId: request.query.diskId }),
      }),
    }),
  });

  typed.route({
    method: getJobRoute.method,
    url: getJobRoute.path,
    schema: { params: jobIdParamsSchema, response: { 200: getJobRoute.response, ...errorSchemas } },
    errorHandler: answerValidation,
    handler: (request, reply) => {
      const job = jobs.get(request.params.jobId);
      if (job !== null) return job;
      void reply.code(404).send(notFoundBody);
      return undefined;
    },
  });

  typed.route({
    method: createJobRoute.method,
    url: createJobRoute.path,
    schema: { body: createJobRoute.body, response: { 201: createJobRoute.response, ...errorSchemas } },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        const job = await jobs.create(request.body);
        void reply.code(201).send(job);
        return undefined;
      } catch (error) {
        refuse(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: updateJobRoute.method,
    url: updateJobRoute.path,
    schema: { params: jobIdParamsSchema, body: updateJobRoute.body, response: { 200: updateJobRoute.response, ...errorSchemas } },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        return await jobs.update(request.params.jobId, request.body);
      } catch (error) {
        refuse(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: deleteJobRoute.method,
    url: deleteJobRoute.path,
    schema: { params: jobIdParamsSchema, response: noContentSchemas },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        await jobs.delete(request.params.jobId);
        void reply.code(204).send(undefined);
        return undefined;
      } catch (error) {
        refuse(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: startRunRoute.method,
    url: startRunRoute.path,
    schema: { params: jobIdParamsSchema, body: startRunRoute.body, response: { 202: startRunRoute.response, ...errorSchemas } },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        const { run } = await runs.start(request.params.jobId, { trigger: "manual", ...request.body });
        void reply.code(202).send({ runId: run.id });
        return undefined;
      } catch (error) {
        refuse(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: listRunsRoute.method,
    url: listRunsRoute.path,
    schema: { querystring: listRunsRoute.query, response: { 200: listRunsRoute.response, ...errorSchemas } },
    errorHandler: answerValidation,
    handler: (request) => runs.list(request.query),
  });

  typed.route({
    method: getRunRoute.method,
    url: getRunRoute.path,
    schema: { params: runIdParamsSchema, response: { 200: getRunRoute.response, ...errorSchemas } },
    errorHandler: answerValidation,
    handler: (request, reply) => {
      const run = runs.get(request.params.runId);
      if (run !== null) return run;
      void reply.code(404).send(notFoundBody);
      return undefined;
    },
  });

  typed.route({
    method: runLogRoute.method,
    url: runLogRoute.path,
    schema: { params: runIdParamsSchema, querystring: runLogRoute.query, response: { 200: runLogRoute.response, ...errorSchemas } },
    errorHandler: answerValidation,
    handler: (request, reply) => {
      try {
        return runs.log(request.params.runId, request.query);
      } catch (error) {
        refuse(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: cancelRunRoute.method,
    url: cancelRunRoute.path,
    schema: { params: runIdParamsSchema, response: acceptedSchemas },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        await runs.cancel(request.params.runId);
        void reply.code(202).send(undefined);
        return undefined;
      } catch (error) {
        refuse(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: markRunSeenRoute.method,
    url: markRunSeenRoute.path,
    schema: { params: runIdParamsSchema, response: noContentSchemas },
    errorHandler: answerValidation,
    handler: (request, reply) => {
      const { runId } = request.params;
      if (runs.get(runId) === null) {
        void reply.code(404).send(notFoundBody);
        return undefined;
      }
      runs.markSeen({ runIds: [runId] });
      void reply.code(204).send(undefined);
      return undefined;
    },
  });

  typed.route({
    method: markRunsSeenRoute.method,
    url: markRunsSeenRoute.path,
    schema: { body: markRunsSeenRoute.body, response: noContentSchemas },
    errorHandler: answerValidation,
    handler: (request, reply) => {
      runs.markSeen(request.body);
      void reply.code(204).send(undefined);
      return undefined;
    },
  });

  typed.route({
    method: diskQueueRoute.method,
    url: diskQueueRoute.path,
    schema: { params: diskIdParamsSchema, response: { 200: diskQueueRoute.response, ...errorSchemas } },
    errorHandler: answerValidation,
    handler: (request, reply) => {
      const { diskId } = request.params;
      if (options.diskExists(diskId)) return runs.queue(diskId);
      void reply.code(404).send(notFoundBody);
      return undefined;
    },
  });
}

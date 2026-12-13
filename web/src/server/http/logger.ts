import { Context, Layer } from "effect";

export interface LogEvent {
  readonly event: string;
  readonly [field: string]: unknown;
}

export interface RequestLoggerShape {
  readonly error: (event: LogEvent) => void;
  readonly info: (event: LogEvent) => void;
}

/** Structured metadata logger. Callers must never pass request bodies, query values, or health data. */
export class RequestLogger extends Context.Service<RequestLogger, RequestLoggerShape>()(
  "hem/RequestLogger",
) {}

export const ConsoleRequestLoggerLayer = Layer.succeed(RequestLogger, {
  error: (event) => console.error(JSON.stringify(event)),
  info: (event) => console.info(JSON.stringify(event)),
});

/** For the stdio MCP server, where stdout carries protocol messages. */
export const StderrRequestLoggerLayer = Layer.succeed(RequestLogger, {
  error: (event) => console.error(JSON.stringify(event)),
  info: (event) => console.error(JSON.stringify(event)),
});

export function elapsedMs(startedAt: number): number {
  return Math.round((performance.now() - startedAt) * 100) / 100;
}

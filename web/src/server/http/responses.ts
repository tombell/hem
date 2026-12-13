import { timingSafeEqual } from "node:crypto";

import { HttpServerResponse } from "effect/http";
import type { HttpServerRequest } from "effect/http";

export function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): HttpServerResponse.HttpServerResponse {
  return HttpServerResponse.jsonUnsafe(body, { headers, status });
}

export function errorResponse(
  status: number,
  category: string,
  message: string,
  headers: Record<string, string> = {},
): HttpServerResponse.HttpServerResponse {
  return jsonResponse(status, { error: { category, message }, ok: false }, headers);
}

export const unauthorizedResponse = (): HttpServerResponse.HttpServerResponse =>
  errorResponse(401, "auth", "Unauthorized", { "WWW-Authenticate": 'Bearer realm="hem-web"' });

export function hasBearerToken(
  request: HttpServerRequest.HttpServerRequest,
  token: string,
): boolean {
  const match = request.headers.authorization?.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return false;
  }
  const actual = Buffer.from(match[1]);
  const expected = Buffer.from(token);
  return actual.byteLength === expected.byteLength && timingSafeEqual(actual, expected);
}

export function requestPath(request: HttpServerRequest.HttpServerRequest): string {
  return new URL(request.url, "http://localhost").pathname;
}

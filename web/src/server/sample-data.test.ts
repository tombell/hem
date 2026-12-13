import { Effect, Layer, Schema } from "effect";
import { describe, expect, test } from "vitest";

import { samplePayloads } from "./sample-data";
import { HealthPayloadSchema } from "./schema";
import { makeDatabaseLayer } from "./sqlite";
import { HealthStore, HealthStoreLayer } from "./store";

describe("sample data", () => {
  const now = new Date("2026-11-05T09:30:00Z");

  test("produces valid weekly imports for both sources that load into the database", async () => {
    const payloads = samplePayloads({ days: 60, now });
    const statuses = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* HealthStore;
        return yield* Effect.forEach(payloads, (payload) =>
          Effect.gen(function* () {
            // Round-trip through JSON to validate the payload as the API receives it.
            const raw = JSON.stringify(payload);
            const decoded = yield* Schema.decodeUnknownEffect(HealthPayloadSchema)(JSON.parse(raw));
            return (yield* store.importPayload(decoded, raw)).status;
          }),
        );
      }).pipe(
        Effect.provide(
          HealthStoreLayer.pipe(Layer.provide(makeDatabaseLayer({ filename: ":memory:" }))),
        ),
      ),
    );
    expect(statuses.every((status) => status === "created")).toBe(true);
    expect(new Set(payloads.map((payload) => payload.source.deviceName))).toEqual(
      new Set(["Sample iPhone", "Sample Apple Watch"]),
    );
    for (const key of ["samples", "sleep", "workouts"] as const) {
      expect(payloads.some((payload) => payload[key].length)).toBe(true);
    }
    // Each source has daily metrics to return.
    for (const name of ["Sample iPhone", "Sample Apple Watch"]) {
      expect(payloads.some((p) => p.source.deviceName === name && p.dailyMetrics.length)).toBe(
        true,
      );
    }
  });

  test("keeps records in the past and is repeatable for the same seed", () => {
    const payloads = samplePayloads({ days: 30, now, seed: 7 });
    const records = payloads.flatMap((p) => [...p.sleep, ...p.workouts, ...p.samples]);
    expect(records.every((row) => Date.parse(row.end) <= +now)).toBe(true);
    expect(samplePayloads({ days: 30, now, seed: 7 })).toEqual(payloads);
  });
});

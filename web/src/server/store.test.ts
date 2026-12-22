import { Effect, Layer, Schema } from "effect";
import { describe, expect, test } from "vitest";

import { HealthPayloadSchema } from "./schema.ts";
import type { HealthPayload } from "./schema.ts";
import { databaseLayer } from "./sqlite.ts";
import { HealthStore, HealthStoreLayer, QueryValidationError } from "./store.ts";

type PayloadInput = Record<string, unknown>;

function runStore<A, E>(effect: Effect.Effect<A, E, HealthStore>): Promise<A> {
  const layer = HealthStoreLayer.pipe(
    Layer.provideMerge(databaseLayer({ filename: ":memory:" })),
    Layer.fresh,
  );
  return Effect.runPromise(effect.pipe(Effect.provide(layer)));
}

function decode(input: PayloadInput): HealthPayload {
  return Schema.decodeUnknownSync(HealthPayloadSchema)(input);
}

function importJson(input: PayloadInput) {
  return Effect.gen(function* () {
    const store = yield* HealthStore;
    return yield* store.importPayload(decode(input), JSON.stringify(input));
  });
}

function payload(overrides: PayloadInput = {}) {
  return {
    generatedAt: "2026-06-08T08:00:00Z",
    range: {
      calendar: "gregorian",
      end: "2026-06-08T00:00:00+01:00",
      kind: "custom",
      start: "2026-06-01T00:00:00+01:00",
      timeZone: "Europe/London",
    },
    schemaVersion: 1,
    source: { app: "Hem", deviceName: "Test iPhone" },
    ...overrides,
  };
}

function heartRateSample(start: string, value: number) {
  return { end: start, start, type: "heartRate", unit: "count/min", value };
}

function runningWorkout(start: string, distance: { unit: string; value: number }) {
  return {
    activityType: "running",
    distance,
    duration: { unit: "min", value: 30 },
    end: start,
    start,
  };
}

describe("importPayload", () => {
  test("creates, deduplicates regardless of key order, then keeps earlier facts", async () => {
    const original = payload({
      dailyMetrics: [{ date: "2026-06-01", steps: { unit: "count", value: 1000 } }],
      samples: [
        {
          end: "2026-06-01T08:00:00Z",
          start: "2026-06-01T08:00:00Z",
          type: "restingHeartRate",
          unit: "count/min",
          value: 55,
        },
      ],
    });
    const reordered = Object.fromEntries(Object.entries(original).toReversed());
    const changed = payload({
      dailyMetrics: [{ date: "2026-06-02", steps: { unit: "count", value: 2000 } }],
    });

    const { created, duplicate, replaced, metrics, samples } = await runStore(
      Effect.gen(function* () {
        const store = yield* HealthStore;
        const created = yield* importJson(original);
        const duplicate = yield* importJson(reordered);
        const replaced = yield* importJson(changed);
        const metrics = yield* store.listDailyMetrics();
        const samples = yield* store.listSamples();
        return { created, duplicate, metrics, replaced, samples };
      }),
    );

    expect(created).toMatchObject({
      counts: { categorySamples: 0, dailyMetrics: 1, samples: 1, sleep: 0, workouts: 0 },
      importId: 1,
      sourceKey: "Test iPhone",
      status: "created",
    });
    expect(duplicate).toMatchObject({ importId: 1, payloadHash: created.payloadHash });
    expect(duplicate.status).toBe("duplicate");
    expect(replaced).toMatchObject({ importId: 1, status: "replaced" });
    expect(metrics.dailyMetrics.map((row) => [row.date, row.value])).toEqual([
      ["2026-06-01", 1000],
      ["2026-06-02", 2000],
    ]);
    expect(samples.samples.map((row) => row.value)).toEqual([55]);
  });

  test("keeps every record type when an overlapping range exports only sleep", async () => {
    const time = "2026-06-03T08:00:00+01:00";
    const week = payload({
      categorySamples: [{ end: time, id: "c", start: time, type: "mindfulSession", value: "done" }],
      dailyMetrics: [{ date: "2026-06-03", steps: { unit: "count", value: 1000 } }],
      samples: [{ ...heartRateSample(time, 60), id: "h" }],
      sleep: [{ end: time, id: "s1", start: time, value: "asleepCore" }],
      workouts: [{ ...runningWorkout(time, { unit: "km", value: 5 }), id: "w" }],
    });
    const day = payload({
      range: {
        ...week.range,
        end: "2026-06-04T00:00:00+01:00",
        start: "2026-06-03T00:00:00+01:00",
      },
      sleep: [{ end: time, id: "s2", start: time, value: "asleepDeep" }],
    });

    const stored = await runStore(
      Effect.gen(function* () {
        const store = yield* HealthStore;
        yield* importJson(week);
        yield* importJson({ ...week, ...day });
        yield* importJson(day);
        return {
          categorySamples: (yield* store.listCategorySamples()).categorySamples.length,
          dailyMetrics: (yield* store.listDailyMetrics()).dailyMetrics.length,
          samples: (yield* store.listSamples()).samples.length,
          sleep: (yield* store.listSleep()).sleep.map((row) => row.externalId),
          workouts: (yield* store.listWorkouts()).workouts.length,
        };
      }),
    );

    expect(stored).toEqual({
      categorySamples: 1,
      dailyMetrics: 1,
      samples: 1,
      sleep: ["s1", "s2"],
      workouts: 1,
    });
  });

  test("keeps simultaneous records with different IDs", async () => {
    const time = "2026-06-03T08:00:00+01:00";
    const input = payload({
      samples: [
        { ...heartRateSample(time, 60), id: "a" },
        { ...heartRateSample(time, 72), id: "b" },
      ],
      sleep: ["a", "b"].map((id) => ({ end: time, id, start: time, value: "inBed" })),
    });

    const stored = await runStore(
      Effect.gen(function* () {
        const store = yield* HealthStore;
        yield* importJson(input);
        yield* importJson({ ...input, generatedAt: "2026-06-09T08:00:00Z" });
        return {
          samples: (yield* store.listSamples()).samples.map((row) => [row.externalId, row.value]),
          sleep: (yield* store.listSleep()).sleep.map((row) => row.externalId),
        };
      }),
    );

    expect(stored).toEqual({
      samples: [
        ["a", 60],
        ["b", 72],
      ],
      sleep: ["a", "b"],
    });
  });

  test("matches records with and without IDs only when their values agree", async () => {
    const time = "2026-06-03T08:00:00+01:00";
    const withoutId = payload({ samples: [heartRateSample(time, 60)] });
    const withIds = payload({
      samples: [
        { ...heartRateSample(time, 72), id: "b" },
        { ...heartRateSample(time, 60), id: "a" },
      ],
    });

    const samples = await runStore(
      Effect.gen(function* () {
        const store = yield* HealthStore;
        yield* importJson(withoutId);
        yield* importJson(withIds);
        yield* importJson(withoutId);
        return (yield* store.listSamples()).samples;
      }),
    );

    expect(samples.map((row) => [row.externalId, row.value])).toEqual([
      ["a", 60],
      ["b", 72],
    ]);
  });

  test("stores sleep that crosses midnight once across consecutive daily exports", async () => {
    const range = payload().range;
    const crossing = {
      end: "2026-06-03T00:40:00+01:00",
      id: "crossing",
      start: "2026-06-02T23:30:00+01:00",
      value: "asleepCore",
    };
    const next = {
      end: "2026-06-03T02:00:00+01:00",
      id: "next",
      start: "2026-06-03T00:40:00+01:00",
      value: "asleepDeep",
    };

    const sleep = await runStore(
      Effect.gen(function* () {
        const store = yield* HealthStore;
        yield* importJson(
          payload({
            range: {
              ...range,
              end: "2026-06-03T00:00:00+01:00",
              start: "2026-06-02T00:00:00+01:00",
            },
            sleep: [crossing],
          }),
        );
        yield* importJson(
          payload({
            range: {
              ...range,
              end: "2026-06-04T00:00:00+01:00",
              start: "2026-06-03T00:00:00+01:00",
            },
            sleep: [next],
          }),
        );
        return (yield* store.listSleep()).sleep;
      }),
    );

    expect(sleep.map((row) => [row.externalId, row.end])).toEqual([
      ["crossing", crossing.end],
      ["next", next.end],
    ]);
  });

  test("keeps the payload hash compatible with databases written by the previous server", async () => {
    const result = await runStore(
      importJson(
        payload({
          dailyMetrics: [{ date: "2026-06-01", steps: { unit: "count", value: 1000 } }],
          ignoredField: true,
          sleep: [
            {
              end: "2026-06-02T06:00:00Z",
              id: " sleep-1 ",
              start: "2026-06-01T23:00:00Z",
              value: "asleepCore",
            },
          ],
        }),
      ),
    );

    // Computed by the pre-Effect importer for the same payload.
    expect(result.payloadHash).toBe(
      "eb4e5140802d88c5160d703a8613fa2ca1b0d69200ba8209e98a145ed17cdd12",
    );
  });
});

describe("record queries", () => {
  test("pages through records with endpoint-scoped cursors", async () => {
    const dailyMetrics = Array.from({ length: 5 }, (_, index) => ({
      date: `2026-06-0${index + 1}`,
      steps: { unit: "count", value: index },
    }));

    const { dates, foreignCursor, missingImport } = await runStore(
      Effect.gen(function* () {
        const store = yield* HealthStore;
        yield* importJson(payload({ dailyMetrics }));

        const dates: Array<string> = [];
        let cursor: string | undefined;
        let firstCursor: string | undefined;
        do {
          const page = yield* store.listDailyMetrics({ cursor, limit: 2 });
          dates.push(...page.dailyMetrics.map((row) => row.date));
          cursor = page.nextCursor ?? undefined;
          firstCursor ??= cursor;
        } while (cursor);

        const foreignCursor = yield* Effect.flip(store.listSamples({ cursor: firstCursor }));
        const missingImport = yield* Effect.flip(store.getImportPayload(99));
        return { dates, foreignCursor, missingImport };
      }),
    );

    expect(dates).toEqual(dailyMetrics.map((row) => row.date));
    expect(foreignCursor).toBeInstanceOf(QueryValidationError);
    expect(foreignCursor.message).toBe("cursor is invalid for this endpoint");
    expect(missingImport._tag).toBe("NotFoundError");
  });

  test("applies caller limits", async () => {
    const error = await runStore(
      Effect.gen(function* () {
        const store = yield* HealthStore;
        return yield* Effect.flip(store.listWorkouts({ limit: 501, maxLimit: 500 }));
      }),
    );
    expect(error.message).toBe("limit must be between 1 and 500");
  });
});

describe("analytics", () => {
  const watch = { app: "Hem", deviceName: "Test Watch" };

  test("summarizes daily metrics per source and unit without treating gaps as zero", async () => {
    const summary = await runStore(
      Effect.gen(function* () {
        const store = yield* HealthStore;
        yield* importJson(
          payload({
            dailyMetrics: [
              { date: "2026-06-01", steps: { unit: "count", value: 1000 } },
              { date: "2026-06-03", steps: { unit: "count", value: 3000 } },
            ],
          }),
        );
        yield* importJson(
          payload({
            dailyMetrics: [
              {
                date: "2026-06-02",
                bodyMass: { unit: "lb", value: 150 },
                steps: { unit: "count", value: 500 },
              },
              { date: "2026-06-03", bodyMass: { unit: "kg", value: 68 } },
            ],
            source: watch,
          }),
        );
        return yield* store.summarizeDailyMetrics({
          endDate: "2026-06-04",
          startDate: "2026-06-01",
        });
      }),
    );

    expect(summary.multipleSourcesWarning).not.toBeNull();
    expect(
      summary.summaries.map(({ sourceKey, metric, unit, daysRecorded, missingDays, sum }) => ({
        daysRecorded,
        metric,
        missingDays,
        sourceKey,
        sum,
        unit,
      })),
    ).toEqual([
      {
        daysRecorded: 1,
        metric: "bodyMass",
        missingDays: 3,
        sourceKey: "Test Watch",
        sum: 68,
        unit: "kg",
      },
      {
        daysRecorded: 1,
        metric: "bodyMass",
        missingDays: 3,
        sourceKey: "Test Watch",
        sum: 150,
        unit: "lb",
      },
      {
        daysRecorded: 1,
        metric: "steps",
        missingDays: 3,
        sourceKey: "Test Watch",
        sum: 500,
        unit: "count",
      },
      {
        daysRecorded: 2,
        metric: "steps",
        missingDays: 2,
        sourceKey: "Test iPhone",
        sum: 4000,
        unit: "count",
      },
    ]);
    expect(summary.summaries.at(-1)).toMatchObject({ latestDate: "2026-06-03", latestValue: 3000 });
  });

  test("rejects summary ranges longer than a year", async () => {
    const error = await runStore(
      Effect.gen(function* () {
        const store = yield* HealthStore;
        return yield* Effect.flip(
          store.summarizeDailyMetrics({ endDate: "2026-01-02", startDate: "2025-01-01" }),
        );
      }),
    );
    expect(error.message).toBe("Date range spans 367 days; maximum is 366 days");
  });

  test("groups sleep by night using a local midday cutoff and flags overlaps", async () => {
    const summary = await runStore(
      Effect.gen(function* () {
        const store = yield* HealthStore;
        yield* importJson(
          payload({
            sleep: [
              // 23:00 BST on 1 June starts the night of 2026-06-01.
              { end: "2026-06-01T23:30:00Z", start: "2026-06-01T22:00:00Z", value: "inBed" },
              { end: "2026-06-02T05:00:00Z", start: "2026-06-01T22:15:00Z", value: "asleepCore" },
              // 10:30 BST on 2 June is before midday, so it still belongs to 2026-06-01.
              { end: "2026-06-02T10:00:00Z", start: "2026-06-02T09:30:00Z", value: "asleepCore" },
              // 13:30 BST on 2 June is after midday: the night of 2026-06-02.
              { end: "2026-06-02T13:00:00Z", start: "2026-06-02T12:30:00Z", value: "asleepREM" },
            ],
          }),
        );
        return yield* store.summarizeSleep({ endDate: "2026-06-02", startDate: "2026-06-01" });
      }),
    );

    expect(summary.timeZone).toBe("Europe/London");
    expect(summary.nights).toEqual([
      {
        hasOverlaps: true,
        intervalCount: 3,
        nightDate: "2026-06-01",
        sourceKey: "Test iPhone",
        stages: [
          { intervalCount: 2, stage: "asleepCore", totalMinutes: 435 },
          { intervalCount: 1, stage: "inBed", totalMinutes: 90 },
        ],
        windowEnd: "2026-06-02T10:00:00Z",
        windowStart: "2026-06-01T22:00:00Z",
      },
      {
        hasOverlaps: false,
        intervalCount: 1,
        nightDate: "2026-06-02",
        sourceKey: "Test iPhone",
        stages: [{ intervalCount: 1, stage: "asleepREM", totalMinutes: 30 }],
        windowEnd: "2026-06-02T13:00:00Z",
        windowStart: "2026-06-02T12:30:00Z",
      },
    ]);
  });

  test("rolls samples up by local day and workouts by unit", async () => {
    const { samples, workouts, invalidTimeZone } = await runStore(
      Effect.gen(function* () {
        const store = yield* HealthStore;
        yield* importJson(
          payload({
            samples: [
              // 23:30 UTC on 1 June is 00:30 on 2 June in London.
              heartRateSample("2026-06-01T23:30:00Z", 60),
              heartRateSample("2026-06-02T08:00:00Z", 80),
              heartRateSample("2026-06-01T08:00:00Z", 50),
            ],
            workouts: [
              runningWorkout("2026-06-01T07:00:00Z", { unit: "km", value: 5 }),
              runningWorkout("2026-06-03T07:00:00Z", { unit: "km", value: 7 }),
              runningWorkout("2026-06-04T07:00:00Z", { unit: "mi", value: 3 }),
            ],
          }),
        );
        return {
          invalidTimeZone: yield* Effect.flip(
            store.summarizeSamples({ daily: true, timeZone: "Mars/Olympus" }),
          ),
          samples: yield* store.summarizeSamples({ daily: true }),
          workouts: yield* store.summarizeWorkouts(),
        };
      }),
    );

    expect(samples.summaries).toEqual([
      {
        avg: 63.33,
        count: 3,
        daily: [
          { avg: 50, count: 1, date: "2026-06-01", max: 50, min: 50 },
          { avg: 70, count: 2, date: "2026-06-02", max: 80, min: 60 },
        ],
        latestStart: "2026-06-02T08:00:00Z",
        latestValue: 80,
        max: 80,
        min: 50,
        sourceKey: "Test iPhone",
        type: "heartRate",
        unit: "count/min",
      },
    ]);
    expect(invalidTimeZone.message).toBe("Invalid IANA timeZone: Mars/Olympus");
    expect(workouts.summaries).toEqual([
      {
        activeEnergy: [],
        activityType: "running",
        count: 3,
        distance: [
          { avg: 6, count: 2, total: 12, unit: "km" },
          { avg: 3, count: 1, total: 3, unit: "mi" },
        ],
        duration: [{ avg: 30, count: 3, total: 90, unit: "min" }],
        latestStart: "2026-06-04T07:00:00Z",
        sourceKey: "Test iPhone",
      },
    ]);
  });

  test("catalogs what each source has recorded", async () => {
    const catalog = await runStore(
      Effect.gen(function* () {
        const store = yield* HealthStore;
        yield* importJson(
          payload({
            categorySamples: [
              {
                end: "2026-06-01T09:00:00Z",
                start: "2026-06-01T09:00:00Z",
                type: "mindfulSession",
                value: "notApplicable",
              },
            ],
            dailyMetrics: [
              { date: "2026-06-01", steps: { unit: "count", value: 1 } },
              { date: "2026-06-05", steps: { unit: "count", value: 1 } },
            ],
          }),
        );
        return yield* store.getDataCatalog();
      }),
    );

    expect(catalog.multipleSourcesWarning).toBeNull();
    expect(catalog.sources).toEqual([
      expect.objectContaining({
        categorySampleTypes: ["mindfulSession"],
        dailyMetrics: [{ name: "steps", unit: "count" }],
        dailyMetricsDateRange: { maxDate: "2026-06-05", minDate: "2026-06-01" },
        importCount: 1,
        latestTimeZone: "Europe/London",
        sampleTypes: [],
        sleepStages: [],
        source: { app: "Hem", deviceName: "Test iPhone" },
        sourceKey: "Test iPhone",
        workoutActivityTypes: [],
      }),
    ]);
  });
});

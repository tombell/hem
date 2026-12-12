// Rebuilds data/sample.sqlite with fictional health data for local development.
import { rmSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { Effect, Layer, Schema } from "effect";

import { samplePayloads } from "../src/server/sample-data.ts";
import { HealthPayloadSchema } from "../src/server/schema.ts";
import { makeDatabaseLayer } from "../src/server/sqlite.ts";
import { HealthStore, HealthStoreLayer } from "../src/server/store.ts";

const { values } = parseArgs({
  // pnpm forwards a literal "--" separator; ignore it so either spelling works.
  args: process.argv.slice(2).filter((arg) => arg !== "--"),
  options: { days: { type: "string", default: "120" }, seed: { type: "string", default: "1" } },
});
const days = Number(values.days);
const seed = Number(values.seed);
if (!Number.isInteger(days) || days < 1 || days > 1000) {
  throw new Error("--days must be 1–1000");
}
if (!Number.isInteger(seed)) {
  throw new Error("--seed must be an integer");
}

const dbPath = resolve(import.meta.dirname, "../data/sample.sqlite");
for (const suffix of ["", "-wal", "-shm"]) {
  rmSync(`${dbPath}${suffix}`, { force: true });
}

const { imports, totals } = await Effect.runPromise(
  Effect.gen(function* () {
    const store = yield* HealthStore;
    const totals = {
      categorySamples: 0,
      dailyMetrics: 0,
      samples: 0,
      sleep: 0,
      workouts: 0,
    };
    let imports = 0;
    for (const payload of samplePayloads({ days, seed })) {
      // Round-trip through JSON to validate the payload as the API receives it.
      const raw = JSON.stringify(payload);
      const decoded = yield* Schema.decodeUnknownEffect(HealthPayloadSchema)(JSON.parse(raw));
      const { counts } = yield* store.importPayload(decoded, raw);
      totals.categorySamples += counts.categorySamples;
      totals.dailyMetrics += counts.dailyMetrics;
      totals.samples += counts.samples;
      totals.sleep += counts.sleep;
      totals.workouts += counts.workouts;
      imports++;
    }
    return { imports, totals };
  }).pipe(
    Effect.provide(
      HealthStoreLayer.pipe(Layer.provideMerge(makeDatabaseLayer({ filename: dbPath }))),
    ),
  ),
);

console.log(`Wrote ${imports} imports covering ${days} days to ${dbPath}`);
console.log(totals);

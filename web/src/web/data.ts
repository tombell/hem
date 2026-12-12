import type { components } from "../contract/index.ts";

export type DailyMetric = components["schemas"]["DailyMetricQueryRow"];
export type Workout = components["schemas"]["WorkoutQueryRow"];
export type Sleep = components["schemas"]["SleepQueryRow"];
export type Source = components["schemas"]["SourceSummary"];
export type Import = components["schemas"]["ImportMetadata"];

export class ApiError extends Error {
  constructor(public status: number) {
    super(
      status === 401
        ? "Your token was not accepted. Connect again with a valid token."
        : status === 429
          ? "Too many requests. Wait a moment, then refresh."
          : "Could not load health data. Check the server and try again.",
    );
  }
}

export async function collection<T>(
  endpoint: string,
  key: string,
  token: string,
  filters: Record<string, string>,
  signal: AbortSignal,
): Promise<Array<T>> {
  const params = new URLSearchParams({ ...filters, limit: "1000" });
  const rows: Array<T> = [];
  const cursors = new Set<string>();
  for (let page = 0; page < 100; page++) {
    // Pages depend on the cursor returned by the previous response.
    const response = await fetch(`../apple-health/${endpoint}?${params}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal,
      cache: "no-store",
    });
    if (!response.ok) {
      throw new ApiError(response.status);
    }
    const body: unknown = await response.json();
    const page =
      typeof body === "object" && body !== null ? new Map(Object.entries(body)) : new Map();
    const items: unknown = page.get(key);
    const hasMore: unknown = page.get("hasMore");
    if (!Array.isArray(items) || typeof hasMore !== "boolean") {
      throw new Error("Unexpected response from the server.");
    }
    // Callers choose T to match the endpoint's documented row type.
    // eslint-disable-next-line typescript/no-unsafe-type-assertion
    rows.push(...(items as Array<T>));
    if (!hasMore) {
      return rows;
    }
    const nextCursor: unknown = page.get("nextCursor");
    if (typeof nextCursor !== "string" || cursors.has(nextCursor)) {
      throw new Error("The server returned an invalid page cursor.");
    }
    cursors.add(nextCursor);
    params.set("cursor", nextCursor);
  }
  throw new Error("This range contains too many records. Choose a shorter range.");
}

export function label(value: string): string {
  return value
    .replaceAll(/([a-z])([A-Z])/g, "$1 $2")
    .replaceAll(/[_-]/g, " ")
    .replace(/^./, (s) => s.toUpperCase());
}
export function day(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
export function rangeDays(start: string, end: string): Array<string> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) {
    return [];
  }
  const first = new Date(`${start}T00:00:00Z`);
  const last = new Date(`${end}T00:00:00Z`);
  if (
    !Number.isFinite(+first) ||
    !Number.isFinite(+last) ||
    first.toISOString().slice(0, 10) !== start ||
    last.toISOString().slice(0, 10) !== end
  ) {
    return [];
  }
  const count = Math.round((+last - +first) / 86_400_000) + 1;
  if (count < 1 || count > 366) {
    return [];
  }
  return Array.from({ length: count }, (_, i) =>
    new Date(+first + i * 86_400_000).toISOString().slice(0, 10),
  );
}
export function timestampRange(start: string, end: string) {
  const last = new Date(`${end}T00:00:00`);
  last.setDate(last.getDate() + 1);
  return { start: new Date(`${start}T00:00:00`).toISOString(), end: last.toISOString() };
}
export function metricSeries(rows: Array<DailyMetric>) {
  const groups = new Map<
    string,
    { key: string; metric: string; unit: string; rows: Array<DailyMetric> }
  >();
  for (const row of rows) {
    const key = JSON.stringify([row.metric, row.unit]);
    let group = groups.get(key);
    if (!group) {
      group = { key, metric: row.metric, unit: row.unit, rows: [] };
      groups.set(key, group);
    }
    group.rows.push(row);
  }
  return [...groups.values()].toSorted((a, b) => a.metric.localeCompare(b.metric));
}
export const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
/** Hides HealthKit's dimensionless "count" unit, which reads as noise next to a value. */
export function unitLabel(unit: string): string {
  return unit === "count" ? "" : unit;
}
export function quantity(value: { value: number; unit: string } | null) {
  return value ? `${number.format(value.value)} ${value.unit}` : "—";
}

export function sourceName(source: unknown, index: number): string {
  if (source && typeof source === "object") {
    if ("deviceName" in source && typeof source.deviceName === "string") {
      return source.deviceName;
    }
    if ("app" in source && typeof source.app === "string") {
      return source.app;
    }
  }
  return `Source ${index + 1}`;
}

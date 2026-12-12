import { useStore } from "@nanostores/preact";
/** @jsxImportSource preact */
import { useEffect, useMemo, useState } from "preact/hooks";

import { ApiError, sourceName, day, rangeDays, timestampRange } from "../data";
import type { DailyMetric, Import, Sleep, Source, Workout } from "../data";
import { dateTime } from "../date-time";
import { useFilters } from "../hooks/use-filters";
import type { Session } from "../queries";
import { Brand } from "./brand";
import { Empty } from "./empty";
import { Icon } from "./icons";
import { ImportsView } from "./imports-view";
import { MetricsView } from "./metrics-view";
import { SleepView } from "./sleep-view";
import { WorkoutsView } from "./workouts-view";

const views = ["Overview", "Metrics", "Sleep", "Workouts", "Imports"] as const;
const icons = {
  Overview: "overview",
  Metrics: "metrics",
  Sleep: "sleep",
  Workouts: "workouts",
  Imports: "imports",
} as const;
/** Each view has its own highlighter, used for the nav swipe and page title. */
const colours = {
  Overview: "hl-yellow",
  Metrics: "hl-pink",
  Sleep: "hl-blue",
  Workouts: "hl-green",
  Imports: "hl-orange",
} as const;
const rangeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "long", timeZone: "UTC" });
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

export function Dashboard({
  session,
  sources: initialSources,
  disconnect,
}: {
  session: Session;
  sources: Array<Source>;
  disconnect: (message?: string) => void;
}) {
  const sourceResult = useStore(session.$sources);
  const sources = sourceResult.data ?? initialSources;
  const [editingDates, setEditingDates] = useState(false);
  const [params, update] = useFilters();
  const requestedView = params.get("view");
  const view = views.find((name) => name === requestedView) ?? "Overview";
  const requestedSource = params.get("source");
  const sourceKey =
    sources.find((source) => source.sourceKey === requestedSource)?.sourceKey ??
    (sources[0]?.sourceKey || "");
  // Default dates follow the current day whenever the dashboard renders.
  // eslint-disable-next-line react/purity
  const now = new Date();
  const today = day(now);
  const end = params.get("end") ?? today;
  const weekStart = new Date(now);
  weekStart.setDate(weekStart.getDate() - 6);
  const start = params.get("start") ?? day(weekStart);
  const dates = useMemo(() => rangeDays(start, end), [start, end]);
  const endpoint = view === "Overview" || view === "Metrics" ? "daily-metrics" : view.toLowerCase();
  const request = useMemo(() => {
    if (!sourceKey || !dates.length) {
      return undefined;
    }
    const filters: Record<string, string> =
      endpoint === "daily-metrics"
        ? { sourceKey, startDate: start, endDate: end }
        : { sourceKey, ...timestampRange(start, end) };
    return session.query<DailyMetric | Workout | Sleep | Import>(
      endpoint,
      endpoint === "daily-metrics" ? "dailyMetrics" : endpoint,
      filters,
    );
  }, [session, sourceKey, start, end, endpoint, dates.length]);
  useEffect(() => () => request?.cancel(), [request]);
  const result = useStore(request?.$store ?? session.$sources);
  const cause = result.error ?? sourceResult.error;
  useEffect(() => {
    if (cause instanceof ApiError && cause.status === 401) {
      disconnect(cause.message);
    }
  }, [cause, disconnect]);
  const source = sources.find((row) => row.sourceKey === sourceKey);
  // The view picks the endpoint, so the rows match that view's row type.
  /* eslint-disable typescript/no-unsafe-type-assertion */
  const data = result.data
    ? {
        metrics: result.data as Array<DailyMetric>,
        workouts: result.data as Array<Workout>,
        sleep: result.data as Array<Sleep>,
        imports: result.data as Array<Import>,
      }
    : undefined;
  /* eslint-enable typescript/no-unsafe-type-assertion */
  const error = cause?.message;
  const activePreset = end === today ? dates.length : 0;
  const showDates = editingDates || !dates.length;
  const title =
    view !== "Overview" || !dates.length
      ? view
      : dates.length === 1
        ? end === today
          ? "Today"
          : "Daily notes"
        : end === today
          ? `Last ${dates.length} days`
          : `${dates.length} days`;
  function preset(days: number) {
    const last = new Date();
    const first = new Date();
    first.setDate(last.getDate() - days + 1);
    update({ start: day(first), end: day(last) });
  }
  function reload() {
    session.$sources.invalidate();
    request?.$store.invalidate();
  }
  return (
    <div class="min-h-screen lg:grid lg:grid-cols-[232px_minmax(0,1fr)]">
      <aside class="border-b-2 border-dashed border-line bg-surface/85 px-3 pt-2 lg:sticky lg:top-0 lg:flex lg:h-screen lg:flex-col lg:border-r-2 lg:border-b-0 lg:border-solid lg:border-r-margin lg:px-4 lg:py-6">
        <div class="flex items-center justify-between lg:px-1">
          <Brand />
          <button
            type="button"
            class="flex items-center gap-1.5 font-hand text-lg font-semibold text-muted hover:text-danger lg:hidden"
            onClick={() => disconnect()}
          >
            <Icon name="logout" class="size-4" />
            Disconnect
          </button>
        </div>
        <nav
          aria-label="Dashboard"
          class="grid grid-cols-5 pb-1 lg:flex lg:mx-0 lg:mt-8 lg:flex-col lg:gap-1.5 lg:px-0 lg:pb-0"
        >
          {views.map((item) => (
            <button
              type="button"
              key={item}
              aria-current={view === item ? "page" : undefined}
              onClick={() => update({ view: item })}
              class={`group flex flex-col items-center gap-0.5 py-1 font-hand text-base sm:text-xl lg:flex-row lg:gap-3 lg:px-3 lg:text-2xl whitespace-nowrap ${view === item ? "font-bold text-ink" : "font-medium text-muted hover:text-ink"}`}
            >
              <Icon name={icons[item]} class="size-6" />
              <span
                class={`hl ${colours[item]} ${view === item ? "" : "before:opacity-0 group-hover:before:opacity-45"}`}
              >
                {item}
              </span>
            </button>
          ))}
        </nav>
        <div class="mt-auto hidden border-t-2 border-dashed border-line pt-4 lg:block">
          <p class="flex items-center gap-2 px-3 text-sm text-muted">
            <span
              aria-hidden="true"
              class="size-2.5 rounded-full border-2 border-marker-green bg-hl-green"
            />
            Connected
          </p>
          {source && (
            <p class="mt-2 px-3 font-hand text-lg leading-tight text-muted">
              Last import
              <br />
              {dateTime(source.lastImportedAt)}
            </p>
          )}
          <button
            type="button"
            class="mt-2 flex w-full items-center gap-2.5 px-3 py-1.5 font-hand text-xl font-semibold text-muted hover:text-danger"
            onClick={() => disconnect()}
          >
            <Icon name="logout" class="size-4" />
            Disconnect
          </button>
        </div>
      </aside>
      <main id="main" class="mx-auto w-full max-w-[1400px] px-4 py-2 sm:px-8 lg:px-8 lg:py-8">
        <header class="flex items-center justify-between gap-2">
          <div class="flex flex-col sm:flex-row sm:flex-wrap sm:items-baseline sm:gap-x-5">
            <h1 class="font-hand text-3xl leading-tight font-bold sm:text-5xl">
              <span class={`hl ${colours[view]}`}>{title}</span>
            </h1>
            {dates.length > 0 && (
              <p class="text-sm text-muted sm:text-base">
                {rangeFormat.formatRange(new Date(start), new Date(end))}
              </p>
            )}
          </div>
          <button type="button" class="button shrink-0" onClick={reload}>
            <Icon name="refresh" class="size-4" />
            Refresh
          </button>
        </header>
        <section
          aria-label="Filters"
          class="filters mt-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-dashed border-muted/50 pb-2 sm:mt-5 sm:pb-4"
        >
          {sources.length === 1 && source && (
            <p class="font-hand text-xl font-semibold text-muted">{sourceName(source.source, 0)}</p>
          )}
          {sources.length > 1 && (
            <label class="flex w-full sm:w-auto sm:min-w-48 sm:flex-1 items-center gap-2 font-hand text-lg font-semibold text-muted">
              <span class="pl-1">Source</span>
              <select
                class="w-full min-w-0 font-hand text-xl"
                value={sourceKey}
                onChange={(e) => update({ source: e.currentTarget.value })}
              >
                {sources.map((row, i) => (
                  <option key={row.sourceKey} value={row.sourceKey}>
                    {sourceName(row.source, i)} · {i + 1}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div role="group" aria-label="Date range presets" class="flex gap-1 max-sm:mx-auto">
            {[7, 30, 90].map((days) => (
              <button
                type="button"
                key={days}
                aria-pressed={activePreset === days}
                class={`h-9 px-2 sm:px-3 font-hand text-lg sm:text-xl whitespace-nowrap ${activePreset === days ? "circled font-bold text-ink" : "font-medium text-muted hover:text-ink"}`}
                onClick={() => preset(days)}
              >
                {days} days
              </button>
            ))}
            <button
              type="button"
              class="px-2 font-hand text-lg font-semibold text-accent disabled:cursor-default sm:hidden"
              disabled={!dates.length}
              aria-controls="custom-dates"
              aria-expanded={showDates}
              onClick={() => setEditingDates(!editingDates)}
            >
              {showDates ? "−" : "+"} Custom
            </button>
          </div>
          <div
            id="custom-dates"
            class={`${showDates ? "flex" : "hidden"} sm:flex items-center gap-1 font-hand text-lg font-semibold text-muted max-sm:mx-auto sm:gap-2`}
          >
            <label class="flex items-center gap-2">
              <span class="sr-only sm:not-sr-only">From</span>
              <input
                type="date"
                class="font-sans"
                value={start}
                max={end}
                onInput={(e) => update({ start: e.currentTarget.value })}
              />
            </label>
            <span aria-hidden="true">–</span>
            <label class="flex items-center gap-2">
              <span class="sr-only">To</span>
              <input
                type="date"
                class="font-sans"
                value={end}
                min={start}
                onInput={(e) => update({ end: e.currentTarget.value })}
              />
            </label>
          </div>
        </section>
        <p
          class={`mt-1 text-xs text-muted ${!showDates && source && endpoint === "daily-metrics" ? "max-sm:hidden" : ""}`}
        >
          {view === "Overview" || view === "Metrics"
            ? "Dates as recorded in the export."
            : `Times shown in ${zone}.`}
          {!source && " No imports yet."}
        </p>
        <div class="mt-3 sm:mt-6" aria-live="polite">
          {!sourceKey ? (
            <Empty
              icon="imports"
              title="Your data will appear here"
              text="Import health data from Hem, then reconnect to load your sources."
            />
          ) : !dates.length ? (
            <Empty
              title="Choose a valid date range"
              text="Select an end date on or after the start date, up to 366 days."
            />
          ) : error ? (
            <div class="panel">
              <p role="alert" class="font-semibold text-danger">
                {error}
              </p>
              <button type="button" class="button mt-4" onClick={reload}>
                Try again
              </button>
            </div>
          ) : !data ? (
            <div class="panel flex items-center gap-3 font-hand text-2xl text-muted" role="status">
              <Pencil />
              <span>Loading your health data…</span>
            </div>
          ) : (
            <>
              {(view === "Overview" || view === "Metrics") && (
                <MetricsView
                  rows={data.metrics}
                  dates={dates}
                  overview={view === "Overview"}
                  metric={params.get("metric")}
                  onSelectMetric={(metric) => update({ metric })}
                />
              )}
              {view === "Workouts" && <WorkoutsView rows={data.workouts} />}
              {view === "Sleep" &&
                (data.sleep.length ? (
                  <SleepView rows={data.sleep} />
                ) : (
                  <Empty
                    icon="sleep"
                    title="No sleep records in this range"
                    text="Sleep stages will appear once they are included in an import."
                  />
                ))}
              {view === "Imports" && <ImportsView rows={data.imports} />}
            </>
          )}
        </div>
        <footer class="mt-6 flex items-center justify-between border-t border-dashed border-line py-2 font-hand text-lg text-muted">
          <span class="lg:hidden">
            {source && `Last import ${dateTime(source.lastImportedAt)}`}
          </span>
          <span class="ml-auto">p. {views.indexOf(view) + 1}</span>
        </footer>
      </main>
    </div>
  );
}

/** A pencil that scribbles while data loads; still when motion is reduced. */
function Pencil() {
  return (
    <svg aria-hidden="true" viewBox="0 0 48 24" class="h-6 w-12 text-marker-blue">
      <path
        class="motion-safe:animate-[scribble_1.4s_linear_infinite]"
        d="M2 16c4-10 8-10 10 0s6 10 10 0 6-10 10 0 6 10 10 0"
        fill="none"
        stroke="currentColor"
        stroke-width="2.5"
        stroke-linecap="round"
        stroke-dasharray="90"
      />
    </svg>
  );
}

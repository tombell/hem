/** @jsxImportSource preact */
import { label, metricSeries, number, unitLabel } from "../data";
import type { DailyMetric } from "../data";
import { calendarDate } from "../date-time";
import { DataTable } from "./data-table";
import { Empty } from "./empty";
import { Icon } from "./icons";
import { markers, MetricChart, Sparkline } from "./metric-chart";

const metricIcons = new Map<string, "energy" | "exercise" | "stand" | "steps" | "distance">([
  ["activeEnergy", "energy"],
  ["exerciseTime", "exercise"],
  ["standTime", "stand"],
  ["steps", "steps"],
  ["walkingRunningDistance", "distance"],
] as const);
function metricName(metric: string) {
  return metric === "walkingRunningDistance" ? "Walking & running" : label(metric);
}

/** Card tilts, cycled so the overview reads like notes pinned to a board. */
const tilts = [
  "sm:rotate-[-0.8deg]",
  "sm:rotate-[0.6deg]",
  "sm:rotate-[-0.3deg]",
  "sm:rotate-[0.9deg]",
];

export function MetricsView({
  rows,
  dates,
  overview,
  metric,
  onSelectMetric,
}: {
  rows: Array<DailyMetric>;
  dates: Array<string>;
  overview: boolean;
  metric: string | null;
  onSelectMetric: (key: string) => void;
}) {
  const groups = metricSeries(rows);
  const selected = groups.find((group) => group.key === metric) ?? groups[0];
  const marker = (key: string) =>
    markers[groups.findIndex((group) => group.key === key) % markers.length];
  return groups.length ? (
    <>
      {overview && (
        <div class="mb-6 grid grid-cols-[repeat(auto-fill,minmax(128px,1fr))] gap-3 sm:grid-cols-[repeat(auto-fill,minmax(180px,1fr))] sm:gap-4">
          {groups.map((group, index) => {
            const latest = group.rows.at(-1);
            if (!latest) {
              return null;
            }
            const current = group.key === selected?.key;
            return (
              <button
                type="button"
                class={`metric-card sketch wiggle flex min-w-0 flex-col p-3 text-left sm:p-4 ${tilts[index % tilts.length]} ${current ? "bg-hl-yellow/45" : "hover:bg-hl-yellow/20"}`}
                key={group.key}
                style={{ "--pen": `var(--color-${marker(group.key)})` }}
                aria-pressed={current}
                onClick={() => onSelectMetric(group.key)}
              >
                <span class="flex w-full items-start justify-between gap-1 font-hand text-lg leading-5 font-semibold text-muted sm:text-xl">
                  <span>{metricName(group.metric)}</span>
                  <Icon
                    name={metricIcons.get(group.metric) ?? "metrics"}
                    class="size-5 text-[var(--pen)]"
                  />
                </span>
                <span class="mt-auto pt-2 sm:pt-3 text-xl font-extrabold tabular-nums sm:text-2xl">
                  <span class={current ? "circled" : ""}>{number.format(latest.value)}</span>{" "}
                  <span class="ml-1 text-sm font-semibold text-muted">{unitLabel(group.unit)}</span>
                </span>
                <span class="mt-2 sm:mt-3 w-full">
                  <Sparkline rows={group.rows} dates={dates} marker={marker(group.key)} />
                </span>
                <span class="mt-1 sm:mt-2 text-xs text-muted">
                  Latest · {calendarDate(latest.date, false)}
                </span>
              </button>
            );
          })}
        </div>
      )}
      {selected && (
        <section class="panel">
          <div class="mb-4 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 class="font-hand text-4xl font-bold">
                <span
                  class="underline-drawn"
                  style={{ "--ul": `var(--color-${marker(selected.key)})` }}
                >
                  {metricName(selected.metric)}
                </span>
              </h2>
              <p class="mt-3 subtle">
                Daily values{unitLabel(selected.unit) && ` · ${selected.unit}`} ·{" "}
                {selected.rows.length} of {dates.length} days recorded
              </p>
            </div>
            <label class="flex min-w-0 items-center gap-3 font-hand text-lg font-semibold text-muted">
              Metric
              <select
                class="min-w-0 font-sans"
                value={selected.key}
                onChange={(e) => onSelectMetric(e.currentTarget.value)}
              >
                {groups.map((group) => (
                  <option key={group.key} value={group.key}>
                    {metricName(group.metric)} · {group.unit}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <MetricChart
            rows={selected.rows}
            dates={dates}
            unit={selected.unit}
            marker={marker(selected.key)}
          />
          <details class="mt-4" open={!overview}>
            <summary>Daily values</summary>
            <DataTable headings={["Date", `Value · ${selected.unit}`]}>
              {dates.map((date) => {
                const value = selected.rows.find((row) => row.date === date)?.value;
                return (
                  <tr key={date}>
                    <td>{date}</td>
                    <td class={value === undefined ? "text-muted" : ""}>
                      {value === undefined ? "No data" : number.format(value)}
                    </td>
                  </tr>
                );
              })}
            </DataTable>
          </details>
        </section>
      )}
    </>
  ) : (
    <Empty
      icon="metrics"
      title="No daily metrics in this range"
      text="Try another date range or source. Missing records are never counted as zero."
    />
  );
}

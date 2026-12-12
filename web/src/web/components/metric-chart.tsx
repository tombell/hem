/** @jsxImportSource preact */
import { useId, useLayoutEffect, useRef, useState } from "preact/hooks";

import { number, unitLabel } from "../data";
import type { DailyMetric } from "../data";
import { calendarDate } from "../date-time";

type Point = { index: number; value: number };

/** Splits values into runs of consecutive recorded days so missing days stay as gaps. */
export function runs(dates: Array<string>, values: Map<string, number>): Array<Array<Point>> {
  const result: Array<Array<Point>> = [];
  let current: Array<Point> = [];
  dates.forEach((date, index) => {
    const value = values.get(date);
    if (value === undefined) {
      if (current.length) {
        result.push(current);
      }
      current = [];
    } else {
      current.push({ index, value });
    }
  });
  if (current.length) {
    result.push(current);
  }
  return result;
}

function niceTicks(min: number, max: number) {
  if (max === min) {
    max = min + 1;
  }
  const rough = (max - min) / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = ([1, 2, 2.5, 5].find((factor) => factor * magnitude >= rough) ?? 10) * magnitude;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks: Array<number> = [];
  for (let tick = lo; tick <= hi + step / 2; tick += step) {
    ticks.push(+tick.toPrecision(12));
  }
  return { lo, hi, ticks };
}

const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short", timeZone: "UTC" });
const H = 240;
const LEFT = 48;
const RIGHT = 14;
const TOP = 16;
const BOTTOM = 30;

/** Marker colours cycled across metrics, so each series keeps its own pen. */
export const markers = [
  "marker-blue",
  "marker-pink",
  "marker-green",
  "marker-orange",
  "marker-purple",
] as const;
export type Marker = (typeof markers)[number];

export function MetricChart({
  rows,
  dates,
  unit,
  marker = "marker-blue",
}: {
  rows: Array<DailyMetric>;
  dates: Array<string>;
  unit: string;
  marker?: Marker;
}) {
  const [active, setActive] = useState<number>();
  const id = useId();
  const hatch = `hatch-${id}`;
  const rough = `rough-${id}`;
  const frame = useRef<HTMLDivElement>(null);
  const [W, setWidth] = useState(920);
  useLayoutEffect(() => {
    const element = frame.current;
    if (!element || typeof ResizeObserver === "undefined") {
      return;
    }
    setWidth(element.clientWidth || 920);
    const observer = new ResizeObserver(() => setWidth(element.clientWidth || 920));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const values = new Map(rows.map((row) => [row.date, row.value]));
  const { lo, hi, ticks } = niceTicks(
    Math.min(0, ...rows.map((row) => row.value)),
    Math.max(0, ...rows.map((row) => row.value)),
  );
  const band = (W - LEFT - RIGHT) / dates.length;
  const x = (index: number) => LEFT + (index + 0.5) * band;
  const y = (value: number) => H - BOTTOM - ((value - lo) / (hi - lo)) * (H - TOP - BOTTOM);
  const series = runs(dates, values);
  const average = rows.reduce((sum, row) => sum + row.value, 0) / rows.length;
  const peak = rows.reduce((best, row) => (row.value > best.value ? row : best));
  const uniquePeak = rows.length > 1 && rows.filter((row) => row.value === peak.value).length === 1;
  const peakIndex = dates.indexOf(peak.date);
  const isolated = new Set(
    series.filter((points) => points.length === 1).map((points) => points[0].index),
  );
  const short = dates.length <= 7;
  const caption = (date: string) =>
    short ? weekday.format(new Date(date)) : calendarDate(date, false);
  const labelX = (index: number) => Math.min(W - (short ? 14 : 25), Math.max(LEFT, x(index)));
  // Thin the pens on dense ranges so daily swings stay readable.
  const pen = Math.min(3.5, Math.max(1.75, band * 0.6));
  const highlighter = Math.min(10, Math.max(3, band * 1.6));
  // Evenly spaced labels, anchored on the most recent day.
  const maxLabels = Math.max(2, Math.min(7, Math.floor((W - LEFT) / (short ? 36 : 72))));
  const labelStep = Math.max(1, Math.ceil((dates.length - 1) / (maxLabels - 1)));
  const labelled = new Set(
    dates.map((_, i) => i).filter((i) => (dates.length - 1 - i) % labelStep === 0),
  );
  const activeDate = active === undefined ? undefined : dates[active];
  const activeValue = activeDate === undefined ? undefined : values.get(activeDate);
  const missing = dates.some((date) => !values.has(date));
  return (
    <>
      <div class="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 font-hand text-lg font-semibold text-muted">
        {rows.length > 1 && (
          <span>
            <span
              aria-hidden="true"
              class="mr-2 inline-block w-6 border-t border-dashed border-muted align-middle"
            />
            Average {number.format(average)} {unitLabel(unit)}
          </span>
        )}
        {uniquePeak && (
          <span class="peak-note">
            High of {number.format(peak.value)}
            {unitLabel(unit) && ` ${unit}`} on {calendarDate(peak.date)}
          </span>
        )}
      </div>
      <div class="relative" ref={frame}>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={`Daily ${unit} values from ${dates[0]} to ${dates.at(-1)}. Exact values are in the table below.`}
          class="w-full overflow-visible select-none"
          onPointerLeave={(event) => {
            if (event.pointerType !== "touch") {
              setActive(undefined);
            }
          }}
        >
          <defs>
            {/* Pencil scribble: a zigzag drawn across each missing day. */}
            <pattern
              id={hatch}
              width="10"
              height="10"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(-35)"
            >
              <path
                d="M0 2.5 L10 2.5 M0 7.5 L10 7.5"
                class="stroke-muted"
                stroke-width="1.4"
                stroke-linecap="round"
                opacity="0.55"
              />
            </pattern>
            {/* A slow, fixed wobble so lines look hand-drawn; at most 1.5px of displacement. */}
            <filter id={rough} filterUnits="userSpaceOnUse" x="0" y="0" width={W} height={H}>
              <feTurbulence type="fractalNoise" baseFrequency="0.015" numOctaves="1" seed="3" />
              <feDisplacementMap in="SourceGraphic" scale="3" />
            </filter>
          </defs>
          {dates.map((date, i) =>
            values.has(date) ? null : (
              <rect
                key={date}
                x={x(i) - band / 2}
                width={band}
                y={TOP}
                height={H - TOP - BOTTOM}
                fill={`url(#${hatch})`}
                filter={`url(#${rough})`}
              />
            ),
          )}
          {ticks.map((tick) => (
            <g key={tick}>
              <line
                x1={LEFT}
                x2={W - RIGHT}
                y1={y(tick)}
                y2={y(tick)}
                class={tick === 0 ? "stroke-ink" : "stroke-line"}
                stroke-dasharray={tick === 0 ? undefined : "6 5"}
                stroke-width={tick === 0 ? 2 : 1.25}
                stroke-linecap="round"
              />
              <text
                x={LEFT - 10}
                y={y(tick) + 4}
                text-anchor="end"
                class="fill-muted tabular-nums"
                font-size="12"
              >
                {number.format(tick)}
              </text>
            </g>
          ))}
          {rows.length > 1 && (
            <line
              x1={LEFT}
              x2={W - RIGHT}
              y1={y(average)}
              y2={y(average)}
              class="stroke-muted"
              stroke-dasharray="5 5"
              stroke-width="1.5"
            />
          )}
          {dates.map((date, i) => {
            const current = activeDate === date;
            if (
              !current &&
              (!labelled.has(i) ||
                (activeDate &&
                  active !== undefined &&
                  Math.abs(labelX(active) - labelX(i)) < (short ? 34 : 58)))
            ) {
              return null;
            }
            return (
              <g key={date} transform={`translate(${labelX(i)} ${H - 6})`}>
                {current && (
                  <path
                    d="M-18 -10L17 -13 -14 -6 18 -8 -16 -1 17 -3"
                    transform={short ? undefined : "scale(1.5 1)"}
                    class="stroke-hl-yellow"
                    fill="none"
                    stroke-width="5"
                  />
                )}
                <text
                  text-anchor="middle"
                  class={current ? "fill-ink font-hand" : "fill-muted font-hand"}
                  font-size="17"
                  font-weight="600"
                >
                  {caption(date)}
                </text>
              </g>
            );
          })}
          {activeDate && active !== undefined && (
            <line
              x1={x(active)}
              x2={x(active)}
              y1={TOP}
              y2={H - BOTTOM}
              class="stroke-muted"
              stroke-width="1.5"
              stroke-dasharray="4 4"
              stroke-linecap="round"
            />
          )}
          {series.map((points) => {
            const d = points.map((p, i) => `${i ? "L" : "M"}${x(p.index)},${y(p.value)}`).join(" ");
            return (
              <g key={points[0].index}>
                {/* A wide highlighter pass under a narrower marker line. */}
                <path
                  d={d}
                  fill="none"
                  class="stroke-hl-yellow"
                  filter={`url(#${rough})`}
                  stroke-width={highlighter}
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  opacity="0.7"
                />
                <path
                  d={d}
                  fill="none"
                  style={{ stroke: `var(--color-${marker})` }}
                  stroke-width={pen}
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              </g>
            );
          })}
          {dates.map((date, i) => {
            const value = values.get(date);
            if (value === undefined || (band < 12 && i !== active && !isolated.has(i))) {
              return null;
            }
            return (
              <circle
                key={date}
                cx={x(i)}
                cy={y(value)}
                r={i === active ? 6 : 3.5}
                class="fill-surface"
                style={{
                  stroke: `var(--color-${marker})`,
                  fill: i === active ? undefined : `var(--color-${marker})`,
                }}
                stroke-width="3"
              />
            );
          })}
          {uniquePeak && (
            <path
              transform={`translate(${x(peakIndex)} ${y(peak.value)})`}
              d="M4 -10C-13 -14 -18 8 -3 10S15 -6 6 -9Q2 -11 -4 -9"
              fill="none"
              class="stroke-ink"
              stroke-width="1.6"
              stroke-linecap="round"
            />
          )}
          {dates.map((date, i) => (
            <rect
              key={date}
              x={x(i) - band / 2}
              width={band}
              y={TOP}
              height={H - TOP - BOTTOM}
              fill="transparent"
              onPointerEnter={(event) => {
                if (event.pointerType !== "touch") {
                  setActive(i);
                }
              }}
              onPointerDown={(event) =>
                setActive(event.pointerType === "touch" && active === i ? undefined : i)
              }
            />
          ))}
        </svg>
        {active !== undefined && activeDate !== undefined && (
          <div
            aria-hidden="true"
            class="chart-note pointer-events-none absolute w-32 -rotate-2 bg-hl-yellow px-2 py-1.5 text-center shadow-[2px_3px_0_rgb(35_40_58/0.15)]"
            style={{
              left: `clamp(0px, ${x(active) - 64}px, 100% - 128px)`,
              top: `${activeValue === undefined ? 0 : y(activeValue) < 94 ? y(activeValue) + 17 : y(activeValue) - 84}px`,
            }}
          >
            <p class="font-hand text-lg leading-none font-semibold">{calendarDate(activeDate)}</p>
            <p class="mt-1 text-sm font-bold tabular-nums">
              {activeValue === undefined ? (
                <span class="font-normal">No record</span>
              ) : (
                <>
                  {number.format(activeValue)} <span class="font-normal">{unitLabel(unit)}</span>
                </>
              )}
            </p>
          </div>
        )}
      </div>
      {missing && (
        <p class="mt-2 flex items-center gap-2 text-sm text-muted">
          <span aria-hidden="true" class="hatch inline-block size-4" />
          Shaded days have no record. They are not counted as zero.
        </p>
      )}
    </>
  );
}

export function Sparkline({
  rows,
  dates,
  marker = "marker-blue",
}: {
  rows: Array<DailyMetric>;
  dates: Array<string>;
  marker?: Marker;
}) {
  const values = new Map(rows.map((row) => [row.date, row.value]));
  const min = Math.min(...rows.map((row) => row.value));
  const max = Math.max(...rows.map((row) => row.value));
  const span = max - min || 1;
  const latest = rows.at(-1);
  const x = (index: number) => ((index + 0.5) / dates.length) * 100;
  const y = (value: number) => 28 - ((value - min) / span) * 24;
  return (
    <svg
      viewBox="0 0 100 32"
      preserveAspectRatio="none"
      aria-hidden="true"
      class="h-8 sm:h-9 w-full overflow-visible"
    >
      {runs(dates, values).map((points) => (
        <path
          key={points[0].index}
          d={points
            .map((p, i) => `${i ? "L" : "M"}${x(p.index)},${y(p.value)}`)
            .join(" ")
            .concat(points.length === 1 ? ` L${x(points[0].index)},${y(points[0].value)}` : "")}
          fill="none"
          style={{ stroke: `var(--color-${marker})` }}
          stroke-width="3"
          stroke-linecap="round"
          stroke-linejoin="round"
          vector-effect="non-scaling-stroke"
        />
      ))}
      {latest && (
        <path
          d={`M${x(dates.indexOf(latest.date))} ${y(latest.value)}h0.01`}
          style={{ stroke: `var(--color-${marker})` }}
          stroke-linecap="round"
          stroke-width="7"
          vector-effect="non-scaling-stroke"
        />
      )}
    </svg>
  );
}
